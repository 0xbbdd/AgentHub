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
withDefaults(
  defineProps<{
    modelValue: string | number | undefined | null;

    options: { value: string | number; label: string }[];

    placeholder?: string;

    width?: string;
    disabled?: boolean;
  }>(),
  { placeholder: "全部", width: "", disabled: false },
);

const emit = defineEmits<{
  (e: "update:modelValue", v: string | number): void;
  (e: "change", v: string | number): void;
}>();


function onPick(v: unknown) {
  const val = (v ?? "") as string | number;
  emit("update:modelValue", val);
  emit("change", val);
}
</script>

<template>
  <el-select
    class="f-el-select"
    :model-value="modelValue ?? ''"
    :placeholder="placeholder"
    :disabled="disabled"
    popper-class="glass-popper"
    :style="width ? { width } : undefined"
    @update:model-value="onPick"
  >
    <el-option v-for="o in options" :key="String(o.value)" :value="o.value" :label="o.label" />
  </el-select>
</template>
