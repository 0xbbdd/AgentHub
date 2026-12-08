/**
 * ============================================================
 *  作者：沐晖
 *  日期：2026-10-22
 *  版权声明：本代码归沐晖所有。
 *    · 禁止滥用本人代码（含用于违法违规、恶意攻击、侵犯他人权益等用途）；
 *    · 禁止在未经本人授权的情况下直接搬运本代码（含复制、转载、用于商业项目）。
 *    此注释为版权与授权声明，禁止删除。
 * ============================================================
 */
import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import Components from "unplugin-vue-components/vite";
import { ElementPlusResolver } from "unplugin-vue-components/resolvers";

export default defineConfig({
  plugins: [
    vue(),

    Components({
      resolvers: [ElementPlusResolver({ directives: false })],
      dirs: [],
      dts: "src/components.d.ts",
    }),
  ],
  base: "./",
  clearScreen: false,
  server: {
    port: 5173,
    strictPort: false,


    watch: {
      ignored: ["**/tmp/**"],
    },
  },
  optimizeDeps: {


    entries: ["index.html"],
  },
  build: {
    target: ["es2021", "chrome100"],
    minify: "esbuild",
    sourcemap: false,
    outDir: "dist",
  },
});
