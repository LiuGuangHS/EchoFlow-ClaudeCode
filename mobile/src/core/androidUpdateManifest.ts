import { PRODUCT_IDENTITY } from '../config/productIdentity.generated'

/** Extra fields in schema 1. Older delivery records remain usable by the release planner. */
export type ApkMetadata = {
  packageName: string
  versionCode: number
  certificateSha256: string
  size: number
  downloadUrl: string
}

export type AndroidUpdate = ApkMetadata & {
  schemaVersion: 1
  platform: 'android'
  destination: 'github-release'
  version: string
  tag: string
  asset: string
  sha256: string
}

export const androidManifestUrl =
  `${PRODUCT_IDENTITY.repoUrl}/releases/latest/download/mobile-release-android.json`

const digest = /^[a-f0-9]{64}$/
const version = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

export function isApkAsset(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 255 &&
    [PRODUCT_IDENTITY.mobileArtifactPrefix, ...PRODUCT_IDENTITY.legacyMobileArtifactPrefixes]
      .some(prefix => value.startsWith(`${prefix}-`) && /^[\w.-]+\.apk$/.test(value.slice(prefix.length + 1)))
}

export function isAndroidUpdate(
  value: unknown,
  repoUrl?: string
): value is AndroidUpdate {
  const allowedRepoUrls = repoUrl ? [repoUrl] : [PRODUCT_IDENTITY.repoUrl, ...PRODUCT_IDENTITY.legacyRepoUrls]
  if (!value || typeof value !== 'object') return false
  const apk = value as AndroidUpdate
  return apk.schemaVersion === 1 && apk.platform === 'android' && apk.destination === 'github-release' &&
    typeof apk.version === 'string' && version.test(apk.version) &&
    typeof apk.tag === 'string' && /^v\d+\.\d+\.\d+$/.test(apk.tag) &&
    isApkAsset(apk.asset) && apk.packageName === PRODUCT_IDENTITY.mobilePackage &&
    Number.isSafeInteger(apk.versionCode) && apk.versionCode > 0 && apk.versionCode <= 0x7fffffff &&
    Number.isSafeInteger(apk.size) && apk.size > 0 && apk.size <= 2 ** 31 &&
    typeof apk.sha256 === 'string' && digest.test(apk.sha256) &&
    typeof apk.certificateSha256 === 'string' && digest.test(apk.certificateSha256) &&
    allowedRepoUrls.some(allowed => apk.downloadUrl === `${allowed}/releases/download/${apk.tag}/${apk.asset}`)
}

/** An unchanged APK may be carried forward under another desktop tag. */
export function sameApk(a: AndroidUpdate, b: AndroidUpdate) {
  return a.packageName === b.packageName && a.versionCode === b.versionCode &&
    a.version === b.version && a.certificateSha256 === b.certificateSha256 &&
    a.size === b.size && a.sha256 === b.sha256
}

/** Release records may contain build or publication details. Cache only the public APK descriptor. */
export function apkDescriptor(apk: AndroidUpdate): AndroidUpdate {
  const { schemaVersion, platform, destination, version, versionCode, tag, asset, packageName,
    size, sha256, certificateSha256, downloadUrl } = apk
  return { schemaVersion, platform, destination, version, versionCode, tag, asset, packageName,
    size, sha256, certificateSha256, downloadUrl }
}
