/**
 * ============================================================
 *  作者：沐晖
 *  日期：2026-10-21
 *  版权声明：本代码归沐晖所有。
 *    · 禁止滥用本人代码（含用于违法违规、恶意攻击、侵犯他人权益等用途）；
 *    · 禁止在未经本人授权的情况下直接搬运本代码（含复制、转载、用于商业项目）。
 *    此注释为版权与授权声明，禁止删除。
 * ============================================================
 */

import { channelName } from "./format";
import traeIcon from "../../assets/channels/trae.png";
import workbuddyIcon from "../../assets/channels/workbuddy.png";
import raccoonIcon from "../../assets/channels/raccoon.png";
import qoderIcon from "../../assets/channels/qoder.png";
import zcodeIcon from "../../assets/channels/zcode.png";

import catpawIcon from "../../assets/channels/catpaw.png";

import autoclawIcon from "../../assets/channels/autoclaw.png";
import autoclawIntlIcon from "../../assets/channels/autoclaw_intl.png";

import clineFreeIcon from "../../assets/channels/cline_free.png";
import clinePassIcon from "../../assets/channels/cline_pass.png";


import accioIcon from "../../assets/channels/accio.png";
import accioCnIcon from "../../assets/channels/accio_cn.png";
import codeartsIcon from "../../assets/channels/codearts.png";
import loomyIcon from "../../assets/channels/loomy.png";

export const CHANNEL_ICONS: Record<string, string> = {
  trae: traeIcon,
  workbuddy: workbuddyIcon,
  workbuddy_ai: workbuddyIcon,
  raccoon: raccoonIcon,
  qoder: qoderIcon,
  qoder_intl: qoderIcon,
  zcode: zcodeIcon,
  catpaw: catpawIcon,
  autoclaw: autoclawIcon,
  autoclaw_intl: autoclawIntlIcon,
  cline_free: clineFreeIcon,
  cline_pass: clinePassIcon,
  accio: accioIcon,
  accio_cn: accioCnIcon,
  codearts: codeartsIcon,
  loomy: loomyIcon,
};

export function channelInitial(id: string, display?: string): string {
  return (display || channelName(id) || id || "?").trim().slice(0, 1).toUpperCase() || "?";
}
