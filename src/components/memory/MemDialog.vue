<!--
  ============================================================
   作者：沐晖
   日期：2026-10-22
   版权声明：本代码归沐晖所有。
     · 禁止滥用本人代码（含用于违法违规、恶意攻击、侵犯他人权益等用途）；
     · 禁止在未经本人授权的情况下直接搬运本代码（含复制、转载、用于商业项目）。
     此注释为版权与授权声明，禁止删除。
  ============================================================
-->
<!--
  AgentHub · 记忆中枢（Memory Hub）
  Copyright (c) 2026 沐晖 (HUIdada1)
  https://github.com/0xbbdd/AgentHub
  本文件为开源项目 AgentHub 的组成部分，作者保留署名权；依据开源协议使用时禁止删除本声明。
-->

<script setup lang="ts">
import { computed } from "vue";

const props = withDefaults(
  defineProps<{

    open: boolean;
    title: string;

    sub?: string;

    width?: string;

    closeOnClickModal?: boolean;
  }>(),
  { sub: "", width: "560px", closeOnClickModal: true },
);

const emit = defineEmits<{
  (e: "update:open", v: boolean): void;

  (e: "closed"): void;
}>();

const model = computed({ get: () => props.open, set: (v: boolean) => emit("update:open", v) });
</script>

<template>
  <el-dialog
    v-model="model"
    class="mem-dialog"
    :width="width"
    align-center
    append-to-body
    :close-on-click-modal="closeOnClickModal"
    @closed="emit('closed')"
  >
    <template #header>

      <slot name="header">
        <div>
          <div class="md-title">{{ title }}</div>
          <div v-if="sub" class="md-sub">{{ sub }}</div>
        </div>
      </slot>
    </template>
    <slot />
    <template v-if="$slots.foot" #footer>
      <div class="md-foot"><slot name="foot" /></div>
    </template>
  </el-dialog>
</template>
