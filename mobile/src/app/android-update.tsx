import { Platform } from 'react-native'
import { Redirect } from 'expo-router'
import { isH5 } from '../state/h5'
import { AndroidUpdateScreen } from '../ui/settings/AndroidUpdateScreen'

export default function AndroidUpdateRoute() {
  if (Platform.OS !== 'android' || isH5) return <Redirect href="/settings" />
  return <AndroidUpdateScreen />
}
