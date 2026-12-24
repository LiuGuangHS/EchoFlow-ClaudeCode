import { requireOptionalNativeModule } from 'expo'
import { fetch as expoFetch } from 'expo/fetch'
import { Directory, File, FileMode, Paths } from 'expo-file-system'
import { AndroidUpdater, type AndroidUpdateNative, type AndroidUpdateState, type ApkCache } from '../../src/core/androidUpdate'
import { UpdateError } from '../../src/core/androidUpdateDownload'
import type { DownloadFetch } from '../../src/core/workspaceDownload'

/** Settings can restore a discovery without starting a network request or opening an APK. */
export async function androidUpdateNotice() {
  try { return await createAndroidUpdater(() => {})?.notice() }
  catch { return undefined }
}

/** The FileProvider grants access to a single checked file in this private cache directory. */
export function createAndroidUpdater(changed: (state: AndroidUpdateState) => void) {
  const native = requireOptionalNativeModule<AndroidUpdateNative>('EchoFlowAndroidUpdate')
  if (!native) return null
  const directory = new Directory(Paths.cache, 'android-updates-v1')
  const notice = new File(directory, 'discovery-v1.json')
  const cache: ApkCache = {
    readNotice() {
      if (!notice.exists || notice.size > 64 * 1024) return
      return { value: JSON.parse(notice.textSync()) as unknown, modified: notice.modificationTime ?? 0 }
    },
    saveNotice(apk) {
      directory.create({ idempotent: true, intermediates: true })
      if (notice.exists) {
        if (notice.size > 64 * 1024) return
        try {
          const previous = JSON.parse(notice.textSync())
          if (previous?.schemaVersion !== undefined && previous.schemaVersion !== 1) return
        } catch { /* Replace only our own unreadable v1 cache. */ }
      }
      const next = new File(directory, 'discovery-v1.tmp')
      next.writeSync(JSON.stringify(apk))
      next.moveSync(notice, { overwrite: true })
    },
    files() {
      return directory.exists ? directory.list().filter((item): item is File => item instanceof File) : []
    },
    open(name, offset) {
      try {
        directory.create({ idempotent: true, intermediates: true })
        const file = new File(directory, name)
        if (offset && (!file.exists || file.size !== offset)) throw new UpdateError('expired')
        if (!file.exists) file.create()
        const handle = file.open(offset ? FileMode.Append : FileMode.Truncate)
        return {
          write(chunk) {
            try {
              handle.writeBytesSync(chunk)
            } catch {
              throw new UpdateError('storage')
            }
          },
          close: () => handle.close(),
        }
      } catch (error) {
        if (error instanceof UpdateError) throw error
        throw new UpdateError('storage')
      }
    },
  }
  return new AndroidUpdater({ native, cache, fetch: expoFetch as DownloadFetch, changed })
}
