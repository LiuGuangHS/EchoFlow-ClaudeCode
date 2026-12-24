import { useEffect, useRef } from 'react'
import { AppState, Platform } from 'react-native'
import { router, useRootNavigationState } from 'expo-router'
import * as Notifications from 'expo-notifications'
import { channelTriggerFor } from './channelIds'
import { ensureNotificationChannel } from './notificationChannel'
import { notificationPresentation } from './notificationPresentation'
import { usePushRegistration } from './PushRegistrationContext'
import { useApp } from './AppContext'
import { usePreferences } from './PreferencesContext'
import { useDashboard } from './DashboardContext'
import { notificationData, routeNotificationResponse, type NotificationRequestData } from '../core/notifications'
import { addressNotice } from './hostAddress'
import { NotificationFallback } from '../core/notificationFallback'
import { CURRENT_PUSH_CATEGORIES, LEGACY_PERSISTED_TAGS } from '../../../src/shared/brandCompatibility'

/** System buttons always open the app and revalidate the exact pending request. */
export function NotificationBridge() {
  const { registry, ready, recoverAddress } = useApp()
  const navigation = useRootNavigationState()
  const {
    preferences,
    ready: preferencesReady,
    error: preferencesError,
  } = usePreferences()
  const { snapshot, fresh } = useDashboard()
  const push = usePushRegistration(snapshot?.hostId)
  const fallback = useRef(new NotificationFallback())
  const handled = useRef(new Set<string>())
  const recovery = useRef(recoverAddress)
  useEffect(() => { recovery.current = recoverAddress }, [recoverAddress])
  useEffect(() => {
    if (Platform.OS === 'web' || !ready) return
    const lifetime = new AbortController()
    const active = new Set<string>()
    const receive = (request: NotificationRequestData) => {
      const notice = addressNotice(notificationData(request))
      if (!notice || !recovery.current || active.has(notice.addressProof) || lifetime.signal.aborted) return
      active.add(notice.addressProof)
      void recovery.current(notice, lifetime.signal)
        .catch(() => {}) // A stale notice or locked credential store must not replace the saved host.
        .finally(() => active.delete(notice.addressProof))
    }
    const presented = () => {
      if (AppState.currentState !== 'active') return
      void Notifications.getPresentedNotificationsAsync()
        .then(entries => entries.forEach(entry => receive(entry.request)))
        .catch(() => {})
    }
    const incoming = Notifications.addNotificationReceivedListener(item => receive(item.request))
    const tapped = Notifications.addNotificationResponseReceivedListener(response => receive(response.notification.request))
    const response = Notifications.getLastNotificationResponse()
    if (response) receive(response.notification.request)
    const listener = AppState.addEventListener('change', state => { if (state === 'active') presented() })
    presented()
    return () => {
      lifetime.abort()
      incoming.remove()
      tapped.remove()
      listener.remove()
    }
  }, [ready])
  useEffect(() => {
    if (Platform.OS === 'web') return
    Notifications.setNotificationHandler({
      handleNotification: async (notification) =>
        notificationPresentation(
          AppState.currentState === 'active',
          notification.request.content.data
        ),
    })
    void Promise.all([
      Notifications.setNotificationCategoryAsync(CURRENT_PUSH_CATEGORIES.tool, [
        {
          identifier: 'deny',
          buttonTitle: '拒绝',
          options: {
            opensAppToForeground: true,
            isAuthenticationRequired: true,
          },
        },
        {
          identifier: 'allow',
          buttonTitle: '允许',
          options: {
            opensAppToForeground: true,
            isAuthenticationRequired: true,
          },
        },
      ]),
      Notifications.setNotificationCategoryAsync(CURRENT_PUSH_CATEGORIES.decision, [
        {
          identifier: 'open',
          buttonTitle: '查看并处理',
          options: { opensAppToForeground: true },
        },
      ]),
      Notifications.setNotificationCategoryAsync(CURRENT_PUSH_CATEGORIES.result, [
        {
          identifier: 'open',
          buttonTitle: '查看结果',
          options: { opensAppToForeground: true },
        },
      ]),
      ensureNotificationChannel(),
      // Keep legacy category registrations so in-flight APNs pushes from older desktops keep actions.
      Notifications.setNotificationCategoryAsync(LEGACY_PERSISTED_TAGS.pushCategoryTool, []),
      Notifications.setNotificationCategoryAsync(LEGACY_PERSISTED_TAGS.pushCategoryDecision, []),
      Notifications.setNotificationCategoryAsync(LEGACY_PERSISTED_TAGS.pushCategoryResult, []),
    ]).catch(() => {})
  }, [])
  useEffect(() => {
    if (Platform.OS === 'web' || !ready || !navigation?.key) return
    let active = true
    const hostIds = new Set(registry.hosts.map((host) => host.id))
    function respond(response: Notifications.NotificationResponse | null) {
      if (!active || !response) return
      if (notificationData(response.notification.request)?.eventType === 'host_address') {
        Notifications.clearLastNotificationResponse()
        return
      }
      const routed = routeNotificationResponse(response, {
        ready: true,
        hostIds,
        handled: handled.current,
        open: (target) => router.push({
          pathname: '/chat/[id]',
          params: {
            id: target.sessionId,
            host: target.hostId,
            ...(target.requestId ? { requestId: target.requestId } : {}),
            ...(target.action ? { notificationAction: target.action } : {}),
          },
        }),
      })
      if (routed) Notifications.clearLastNotificationResponse()
    }
    const subscription =
      Notifications.addNotificationResponseReceivedListener(respond)
    respond(Notifications.getLastNotificationResponse())
    return () => {
      active = false
      subscription.remove()
    }
  }, [registry.hosts, ready, navigation?.key])
  useEffect(() => {
    if (
      Platform.OS === 'web' ||
      !snapshot ||
      !fresh ||
      !preferencesReady ||
      preferencesError
    )
      return
    const host = registry.hosts.find((item) => item.id === snapshot.hostId)
    if (!host) return
    const currentFallback = fallback.current
    void currentFallback
      .observe(snapshot, push?.status, preferences, {
        permitted: async () => (await Notifications.getPermissionsAsync()).granted,
        schedule: (event) =>
          Notifications.scheduleNotificationAsync({
            identifier: `${snapshot.hostId}:${event.key}`,
            content: {
              title:
                snapshot.sessions.find(
                  (session) => session.id === event.sessionId
                )?.title || host.name,
              subtitle: host.name,
              body: event.preview,
              categoryIdentifier: event.category,
              sound: 'default',
              data: {
                hostId: snapshot.hostId,
                sessionId: event.sessionId,
                requestId: event.requestId ?? '',
                eventType: event.kind,
              },
            },
            trigger: channelTriggerFor(Platform.OS, event.kind),
          }),
      })
      .catch(() => {})
    return () => currentFallback.cancel()
  }, [
    snapshot,
    fresh,
    registry.hosts,
    preferences,
    preferencesReady,
    preferencesError,
    push?.status,
  ])
  return null
}
