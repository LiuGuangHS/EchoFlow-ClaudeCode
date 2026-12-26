package com.echoflow.code.localruntime

import java.io.File
import java.util.UUID
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class LocalRuntimeTest {
  @get:Rule val temp = TemporaryFolder()
  private val manager = LocalRuntime(startupTimeoutMs = 2_000)
  private lateinit var binary: File
  private lateinit var cache: File

  @Before fun prepare() {
    cache = temp.newFolder("private cache")
    File(cache, "existing").writeText("keep")
    binary = temp.newFile("libagentmates-sidecar.so")
    binary.writeText(checkNotNull(javaClass.getResource("/sidecar.sh")).readText())
    check(binary.setExecutable(true))
  }

  @After fun cleanup() = runBlocking {
    manager.destroy()
    waitForCleanup()
  }

  private fun mode(value: String) = File(temp.root, "mode").writeText(value)

  private suspend fun waitForCleanup() = withTimeout(5_000) {
    while (cache.list()?.size != 1) delay(20)
    assertEquals("keep", File(cache, "existing").readText())
  }

  @Test fun missingBinaryLeavesExistingCacheAlone() = runBlocking {
    check(binary.delete())
    val failure = runCatching { manager.start(binary, cache) }.exceptionOrNull()
    assertTrue(failure is IllegalStateException)
    assertEquals(listOf("existing"), cache.list()?.toList())
  }

  @Test fun sharesOneProcessDrainsBothPipesAndStopsOnlyTheMatchingInstance() = runBlocking {
    mode("noisy")
    val (first, concurrent) = List(2) { async { manager.start(binary, cache) } }.awaitAll()
    val id = first["instanceId"] as String
    assertEquals(UUID.fromString(id).toString(), id)
    assertTrue(first == concurrent)
    assertEquals(listOf(id), File(temp.root, "started").readLines())
    assertEquals(41002, first["port"])
    assertEquals("fixture", first["providerId"])
    assertTrue((first["credential"] as String).length >= 32)
    val project = File(first["workDir"] as String)
    assertEquals("project", project.name)
    val root = checkNotNull(project.parentFile)
    assertEquals(cache.canonicalFile, root.parentFile)
    assertFalse(File(temp.root, "eof-$id").exists())
    manager.stop(id)
    assertTrue(File(temp.root, "eof-$id").exists())
    assertFalse(root.exists())
    assertTrue(binary.exists())

    val next = manager.start(binary, cache)
    assertNotEquals(id, next["instanceId"])
    assertTrue(first["credential"] != next["credential"])
    assertNotEquals(first["workDir"], next["workDir"])
    manager.stop(id)
    assertTrue(next == manager.start(binary, cache))
    manager.destroy()
    waitForCleanup()
    assertTrue(File(temp.root, "eof-${next["instanceId"]}").exists())
  }

  @Test fun rejectsBadReceiptsAndReleasesEachDirectoryBeforeRetry() = runBlocking {
    for (invalid in listOf("stale", "version", "zero", "high", "string", "fraction", "outside", "blank", "malformed")) {
      mode(invalid)
      val failure = runCatching { manager.start(binary, cache) }.exceptionOrNull()
      assertTrue(invalid, failure is IllegalStateException && "receipt" in failure.message.orEmpty())
      assertFalse(failure.toString().contains("private-fixture"))
      assertFalse(failure.toString().contains(temp.root.path))
      assertEquals(listOf("existing"), cache.list()?.toList())
    }
    mode("valid")
    assertEquals(41002, manager.start(binary, cache)["port"])
  }

  @Test fun activityExitCancelsStartupAndAllowsTheNextActivityToStart() = runBlocking {
    mode("timeout")
    val pending = async { runCatching { manager.start(binary, cache) } }
    withTimeout(1_500) {
      while (!File(temp.root, "started").isFile) delay(20)
    }
    manager.stopCurrent()
    assertTrue("stopped" in pending.await().exceptionOrNull()?.message.orEmpty())
    waitForCleanup()
    mode("valid")
    assertEquals(41002, manager.start(binary, cache)["port"])
  }

  @Test fun reapsEarlyExitTimeoutAndUnexpectedExitAfterReadiness() = runBlocking {
    for ((failure, reason) in listOf("exit" to "exited", "timeout" to "timed out")) {
      mode(failure)
      val error = runCatching { manager.start(binary, cache) }.exceptionOrNull()
      assertTrue(error is IllegalStateException && reason in error.message.orEmpty())
      assertEquals(listOf("existing"), cache.list()?.toList())
    }
    mode("crash")
    val previous = manager.start(binary, cache)
    File(temp.root, "exit").createNewFile()
    waitForCleanup()
    mode("valid")
    assertNotEquals(previous["instanceId"], manager.start(binary, cache)["instanceId"])
  }
}
