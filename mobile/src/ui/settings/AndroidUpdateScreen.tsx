import { useCallback, useState } from 'react'
import { ScrollView, View } from 'react-native'
import { useFocusEffect } from 'expo-router'
import Constants from 'expo-constants'
import { createAndroidUpdater } from '../../../modules/echoflow-android-update'
import type { AndroidUpdateState } from '../../core/androidUpdate'
import type { UpdateIssue } from '../../core/androidUpdateDownload'
import { formatBytes } from '../../core/changesView'
import { useConnection } from '../../state/AppContext'
import { Button, Card, InlineError, ListRow, Mono, NavBar, ScreenView, Separator, useColors } from '../kit'
import { Text } from '../Text'
import { type } from '../palette'
import { versionLabel } from './deliveryModel'

const status: Record<AndroidUpdateState['phase'], string> = {
  checking: '正在检查更新…',
  current: '已是最新版本',
  available: '发现新版本',
  downloading: '正在下载更新',
  verifying: '正在校验安装包和签名…',
  ready: '安装包已通过校验',
  permission: '请在系统设置中允许安装来自此应用的更新，返回后再次点安装。',
  installer: '已打开系统安装程序，请在系统中确认升级。',
  failed: '更新未完成',
}

const issues: Record<UpdateIssue, string> = {
  network: '网络连接中断，请检查网络后重试。',
  desktop: '这台电脑暂时无法中继更新。请升级桌面端或恢复手机直连后重试。',
  manifest: '发布记录缺少有效的 Android 更新信息，请稍后重新检查。',
  mismatch: '更新来源与已检查的安装包不一致，请重新检查。',
  integrity: '安装包的大小、版本或 SHA-256 校验失败，请重新下载。',
  identity: '应用包名不同，无法原地升级。安装正确的新应用后，请重新扫码配对并授权通知。',
  signature: '安装包签名与本机应用不一致，已阻止安装。',
  storage: '无法读写安装包，请检查可用存储空间后重试。',
  installer: '无法打开系统安装程序，请检查安装权限后重试。',
  expired: '安装包已过期或被系统清理，请重新下载。',
  unavailable: '当前应用缺少 Android 更新组件，请使用包含此组件的原生安装包。',
}

export function AndroidUpdateScreen() {
  const colors = useColors()
  const { host, credential } = useConnection()
  const [state, setState] = useState<AndroidUpdateState>({ phase: 'checking', bytes: 0 })
  const [updater] = useState(() => createAndroidUpdater(setState))
  useFocusEffect(useCallback(() => {
    if (!updater) return
    void updater.focus(host && credential !== undefined ? { host, credential } : undefined)
    return () => updater.blur()
  }, [host, credential, updater]))

  const { apk, phase, bytes, issue, source } = state
  const progress = apk ? Math.floor(bytes * 100 / apk.size) : 0
  const busy = phase === 'checking' || phase === 'downloading' || phase === 'verifying'
  const installable = phase === 'ready' || phase === 'permission' || phase === 'installer'
  return (
    <ScreenView>
      <NavBar floating title="应用更新" />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 20, paddingBottom: 40, gap: 16 }}>
        <Card>
          <ListRow
            title="当前版本"
            value={versionLabel(Constants.expoConfig?.version, Constants.nativeBuildVersion)}
            style={{ paddingHorizontal: 0 }}
          />
          {apk && (
            <>
              <Separator inset={0} />
              <ListRow
                title="更新版本"
                value={versionLabel(apk.version, String(apk.versionCode))}
                subtitle={`${formatBytes(apk.size)} · ${state.restored ? '上次检查的版本' : source === 'relay' ? '电脑中继' : '手机直连'}`}
                style={{ paddingHorizontal: 0 }}
              />
            </>
          )}
          {updater && (
            <Text accessibilityLiveRegion="polite" style={[type.body, { color: colors.ink }]}>
              {status[phase]}
            </Text>
          )}
          {apk && (phase === 'downloading' || (phase === 'available' && bytes > 0)) && (
            <View
              accessible
              accessibilityRole="progressbar"
              accessibilityLabel="下载进度"
              accessibilityValue={{ min: 0, max: 100, now: progress }}
              style={{ gap: 8 }}
            >
              <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.fill, overflow: 'hidden' }}>
                <View style={{ flex: 1, width: `${progress}%`, backgroundColor: colors.run }} />
              </View>
              <Mono style={[type.meta, { color: colors.ink2 }]}>
                {progress}% · {formatBytes(bytes)} / {formatBytes(apk.size)}
              </Mono>
            </View>
          )}
          <InlineError text={!updater ? issues.unavailable : issue && issues[issue]} />
        </Card>
        {updater && (
          <>
            {phase === 'available' && (
              <Button
                title={bytes > 0 ? '继续下载' : '下载更新'}
                onPress={() => void updater.download()}
              />
            )}
            {phase === 'downloading' && (
              <Button title="取消下载" variant="secondary" onPress={() => updater.cancel()} />
            )}
            {installable && (
              <Button title="安装更新" onPress={() => void updater.install()} />
            )}
            {!busy && (
              <Button title="重新检查" variant="secondary" onPress={() => void updater.check()} />
            )}
          </>
        )}
      </ScrollView>
    </ScreenView>
  )
}
