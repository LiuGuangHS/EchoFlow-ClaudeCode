package com.echoflow.code.localruntime

import android.content.Context
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

class LocalRuntimeModule : Module() {
  private val manager = LocalRuntime()
  private val context: Context
    get() = appContext.reactContext?.applicationContext ?: throw Exceptions.ReactContextLost()
  private val binary: File
    get() = File(context.applicationInfo.nativeLibraryDir, "libagentmates-sidecar.so")

  override fun definition() = ModuleDefinition {
    Name("EchoFlowLocalRuntime")

    Property("available") { binary.isFile }
    AsyncFunction("start") Coroutine { -> manager.start(binary, context.noBackupFilesDir) }
    AsyncFunction("stop") Coroutine { instanceId: String -> manager.stop(instanceId) }

    OnActivityDestroys {
      if (appContext.currentActivity?.isChangingConfigurations != true) manager.stopCurrent()
    }
    OnDestroy { manager.destroy() }
  }
}
