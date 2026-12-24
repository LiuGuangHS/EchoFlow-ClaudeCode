package com.echoflow.code.update

import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.security.MessageDigest

class UpdateFileProvider : FileProvider()

@Suppress("DEPRECATION")
class AndroidUpdateModule : Module() {
  private val context: Context
    get() = appContext.reactContext?.applicationContext ?: throw Exceptions.ReactContextLost()

  private val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P)
    PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES

  private data class Verified(val file: File, val size: Long, val modified: Long)

  @Volatile private var verified: Verified? = null

  override fun definition() = ModuleDefinition {
    Name("EchoFlowAndroidUpdate")

    AsyncFunction("installed") {
      val installed = installedPackage()
      mapOf(
        "packageName" to installed.packageName,
        "versionCode" to installed.code(),
        "certificateSha256" to (installed.signer() ?: "")
      )
    }

    AsyncFunction("verify") { code: Int, sha256: String, size: Double, version: String, certificate: String ->
      verify(code, sha256, size.toLong(), version, certificate)
    }

    Function("openInstaller") { code: Int, sha256: String ->
      openInstaller(code, sha256)
    }
  }

  private fun installedPackage(): PackageInfo =
    context.packageManager.getPackageInfo(context.packageName, flags)

  private fun PackageInfo.code(): Long =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) longVersionCode else versionCode.toLong()

  private fun PackageInfo.signer(): String? {
    // Only the current signer counts. A certificate in rotation history is not sufficient.
    val signers = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) signingInfo?.apkContentsSigners else signatures
    val signer = signers?.singleOrNull() ?: return null
    return MessageDigest.getInstance("SHA-256").digest(signer.toByteArray()).hex()
  }

  private fun ByteArray.hex() = joinToString("") { "%02x".format(it) }

  private fun apk(code: Int, sha256: String): File {
    require(code > 0 && sha256.matches(Regex("[0-9a-f]{64}")))
    return File(context.cacheDir, "android-updates-v1/$code-$sha256.apk")
  }

  private fun verify(code: Int, sha256: String, size: Long, version: String, certificate: String): String {
    val installed = installedPackage()
    if (code <= installed.code()) return "integrity"
    if (installed.signer() != certificate) return "signature"
    val file = apk(code, sha256)
    val modified = file.lastModified()
    if (!file.isFile || size <= 0 || file.length() != size) return "integrity"
    val digest = MessageDigest.getInstance("SHA-256")
    file.inputStream().use { input ->
      val block = ByteArray(128 * 1024)
      while (true) {
        val count = input.read(block)
        if (count < 0) break
        digest.update(block, 0, count)
      }
    }
    if (digest.digest().hex() != sha256) return "integrity"
    val archive = context.packageManager.getPackageArchiveInfo(file.absolutePath, flags) ?: return "integrity"
    if (archive.packageName != installed.packageName) return "identity"
    if (archive.code() != code.toLong() || archive.versionName != version) return "integrity"
    if (archive.signer() != certificate) return "signature"
    if (file.length() != size || file.lastModified() != modified) return "integrity"
    verified = Verified(file, size, modified)
    return "verified"
  }

  private fun openInstaller(code: Int, sha256: String): String {
    val checked = checkNotNull(verified)
    verified = null
    val file = apk(code, sha256)
    check(checked.file == file && checked.size == file.length() && checked.modified == file.lastModified())
    val activity = checkNotNull(appContext.currentActivity)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.packageManager.canRequestPackageInstalls()) {
      activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}")))
      return "permission"
    }
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.android-update", file)
    val install = Intent(Intent.ACTION_VIEW)
      .setDataAndType(uri, "application/vnd.android.package-archive")
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    activity.startActivity(install)
    return "installer"
  }
}
