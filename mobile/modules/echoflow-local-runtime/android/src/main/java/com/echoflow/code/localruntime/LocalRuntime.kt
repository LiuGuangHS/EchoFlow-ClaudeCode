package com.echoflow.code.localruntime

import android.os.Build
import java.io.File
import java.io.IOException
import java.security.SecureRandom
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import org.json.JSONTokener

internal class LocalRuntime(private val startupTimeoutMs: Long = 30_000) {
  private companion object {
    // React can recreate the module while the previous child is still draining.
    val storageOwner = Mutex()
  }
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  private var current: Instance? = null

  private class Instance {
    val id = UUID.randomUUID().toString()
    val ready = CompletableDeferred<Map<String, Any>>()
    lateinit var job: Job
    @Volatile var process: Process? = null
    var failure = "Could not start local runtime"
    var cleaned = true
  }

  suspend fun start(binary: File, storage: File): Map<String, Any> {
    while (true) {
      val instance: Instance
      val stopping: Boolean
      synchronized(this) {
        check(scope.isActive) { "Local runtime module closed" }
        val active = current
        stopping = active != null && (active.job.isCancelled ||
          (active.ready.isCompleted && active.process?.exited() == true))
        instance = active ?: begin(binary, storage)
      }
      if (!stopping) return instance.ready.await()
      instance.job.join()
    }
  }

  suspend fun stop(instanceId: String) {
    val instance = synchronized(this) { current?.takeIf { it.id == instanceId } } ?: return
    instance.job.cancelAndJoin()
    check(instance.cleaned) { "Could not clean up local runtime" }
  }

  @Synchronized fun stopCurrent() {
    current?.job?.cancel()
  }

  fun destroy() = scope.cancel()

  // One job owns the child and its directory from creation through exit.
  private fun begin(binary: File, storage: File): Instance {
    val instance = Instance()
    current = instance
    instance.job = scope.async {
      storageOwner.withLock { runInstance(instance, binary, storage) }
    }
    instance.job.invokeOnCompletion { cause ->
      synchronized(this) { if (current === instance) current = null }
      // Never forward child output, paths, or the parser's copy of the receipt to JS.
      if (cause != null) {
        val message = when (cause) {
          is TimeoutCancellationException -> "Local runtime startup timed out"
          is CancellationException -> "Local runtime stopped"
          else -> instance.failure
        }
        instance.ready.completeExceptionally(IllegalStateException(message))
      }
    }
    return instance
  }

  private suspend fun CoroutineScope.runInstance(instance: Instance, binary: File, storage: File) {
    check(binary.isFile)
    val root = File(storage.canonicalFile, "agentmates")
    check(root.mkdir() || (root.isDirectory && root.canonicalFile == root))
    // Only the launch receipt and disposable files belong to this process.
    val tmp = File(root, "run-${instance.id}")
    check(tmp.mkdir())
    instance.cleaned = false
    try {
      val credential = ByteArray(32).also { SecureRandom().nextBytes(it) }
        .joinToString("") { "%02x".format(it) }
      val ready = File(tmp, "ready.json")
      ensureActive()
      val child = spawn(binary, root, ready, instance.id, credential)
      instance.process = child
      try {
        launch { drain(child) }
        instance.failure = "Local runtime exited before readiness"
        withTimeout(startupTimeoutMs) {
          while (!ready.exists()) {
            check(!child.exited())
            delay(50)
          }
        }
        instance.failure = "Invalid local runtime receipt"
        val connection = readReceipt(ready, instance.id, credential)
        instance.failure = "Local runtime exited before readiness"
        ensureActive()
        check(!child.exited())
        instance.ready.complete(connection)
        runInterruptible { child.waitFor() }
      } finally {
        shutdown(child, instance.ready.isCompleted)
      }
    } finally {
      removeTree(tmp)
      instance.cleaned = !tmp.exists()
    }
  }

  private fun spawn(binary: File, root: File, ready: File, id: String, credential: String): Process {
    val tmp = checkNotNull(ready.parentFile)
    val builder = ProcessBuilder(
      binary.absolutePath, "server", "--app-root", root.path,
      "--host", "127.0.0.1", "--port", "0", "--auth-required"
    ).directory(root).redirectErrorStream(true)
    builder.environment().apply {
      clear()
      put("HOME", root.path)
      put("CLAUDE_CONFIG_DIR", File(root, ".claude").path)
      put("TMPDIR", tmp.path)
      put("ECHOFLOW_LOCAL_ACCESS_TOKEN", credential)
      put("ECHOFLOW_MOBILE_INSTANCE", id)
      put("ECHOFLOW_MOBILE_READY_PATH", ready.path)
    }
    return builder.start()
  }

  private fun readReceipt(file: File, id: String, credential: String): Map<String, Any> {
    check(file.isFile && file.canonicalFile == file && file.length() in 1..16_384L)
    val json = JSONTokener(file.readBytes().decodeToString(throwOnInvalidSequence = true))
    val receipt = json.nextValue() as JSONObject
    check(json.nextClean() == '\u0000')
    check(receipt.opt("protocol") == 2 && receipt.opt("instanceId") == id)
    val port = receipt.opt("port")
    check(port is Int && port in 1..65535)
    val project = File(file.parentFile!!.parentFile, "project")
    check(receipt.opt("workDir") == project.path && project.isDirectory && project.canonicalFile == project)
    return mapOf(
      "instanceId" to id, "port" to port, "credential" to credential,
      "workDir" to project.path
    )
  }

  private fun drain(child: Process) {
    try {
      child.inputStream.use { input ->
        val buffer = ByteArray(8192)
        while (input.read(buffer) != -1) { /* Discard both output streams. */ }
      }
    } catch (_: IOException) {
      // Shutdown can close the pipe during a read.
    }
  }

  private suspend fun shutdown(child: Process, ready: Boolean) = withContext(NonCancellable) {
    // The stdin pipe is the parent's lifetime signal, including on Android process death.
    runCatching { child.outputStream.close() }
    // A ready server can have a CLI to terminate and drain before it exits.
    val graceMs = if (ready) 15_000L else 2_000L
    if (withTimeoutOrNull(graceMs) { runInterruptible { child.waitFor() } } == null) {
      if (Build.VERSION.SDK_INT >= 26) child.destroyForcibly() else child.destroy()
      child.waitFor()
    }
    runCatching { child.inputStream.close() }
  }

  // Process.isAlive requires API 26.
  private fun Process.exited(): Boolean = try {
    exitValue()
    true
  } catch (_: IllegalThreadStateException) {
    false
  }

  private fun removeTree(file: File) {
    // A temporary directory can contain links to files outside this run.
    if (file.isDirectory && file.canonicalFile == file) file.listFiles()?.forEach(::removeTree)
    file.delete()
  }
}
