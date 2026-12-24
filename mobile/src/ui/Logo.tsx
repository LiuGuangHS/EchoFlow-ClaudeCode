import { Image } from 'react-native'
import { PRODUCT_NAME } from '../config/productIdentity.generated'

/**
 * PRODUCT_NAME 的自有标志：assets/icon.png 由仓库根目录的
 * brand/echoflow-logo.svg 生成，供 app.json 与移动端界面共同使用。图标自带配色，按正方形渲染避免拉伸。
 */
// Metro 会把这个 require 编成打包资源 id。bun 测试通过 mock.module 替换该路径，
// 因此测试进程不会去解析 PNG 字节。
const APP_ICON = require('../../assets/icon.png')

export function Logo({ size = 34, label = `${PRODUCT_NAME} 标志` }: { size?: number; label?: string }) {
  return (
    <Image
      source={APP_ICON}
      style={{ width: size, height: size, resizeMode: 'contain' }}
      accessibilityRole="image"
      accessibilityLabel={label}
    />
  )
}
