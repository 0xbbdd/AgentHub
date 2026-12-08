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
import { createApp } from "vue";
import { createPinia } from "pinia";
import { isElectron } from "./api/ipc";
import { probeCaps } from "./api/caps";
import { refreshRemoteState } from "./api/remote";
import { getToken } from "./api/web-transport";


import "element-plus/es/components/message/style/css";
import "element-plus/es/components/message-box/style/css";

import "element-plus/theme-chalk/dark/css-vars.css";
import App from "./App.vue";


import "./assets/phosphor/phosphor-used.css";
import "./styles/global.css";
import "./styles/skills.css";
import "./styles/sync.css";
import "./styles/memory.css";
import "./styles/element.css";
import "./styles/auditor-theme.css";

const app = createApp(App);
app.use(createPinia());

async function bootstrap() {
  if (isElectron()) {
    void refreshRemoteState();
    app.mount("#app");
    return;
  }
  const caps = await probeCaps();
  if (caps && !getToken()) {
    const { default: WebLogin } = await import("./views/WebLogin.vue");
    createApp(WebLogin).mount("#app");
    return;
  }
  app.mount("#app");
}
void bootstrap();
