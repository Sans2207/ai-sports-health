/**
 * 顺序不能换：postcss-import 先把 `globals.css` 里的 `@tailwind` 指令与令牌内联进来，
 * 再交给 tailwindcss 处理，最后 autoprefixer 补前缀。
 */
export default {
  plugins: {
    'postcss-import': {},
    tailwindcss: {},
    autoprefixer: {},
  },
};
