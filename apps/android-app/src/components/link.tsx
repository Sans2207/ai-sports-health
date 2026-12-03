/**
 * App 内部用的链接组件 —— 直接复用给 `next/link` 写的那份 shim。
 *
 * 为什么不让 App 自己的代码也写 `import Link from 'next/link'`：
 * 那个 alias 存在的目的是"让产品组件原样跑"，不是给新代码用的语法糖。
 * 新代码用这个名字，读的人一眼就知道是本地的。
 */

export { default as Link } from '../shims/next-link';