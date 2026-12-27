<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import {
  extractSpec,
  generateSchematic,
  listProviders,
  reviseDesign,
  type CircuitSpec,
  type GenerationSummary,
  type ProviderStatus,
  type ReviseSummary,
} from '@/api/tasks';
import { useAuthStore } from '@/stores/auth';

// 设计操作台：在一个任务里按「需求 → 抽取 → 生成 → 改版」顺序推进，结果就地展示。
const props = defineProps<{ taskId: string }>();
const emit = defineEmits<{ (event: 'done'): void }>();

const auth = useAuthStore();

const prompt = ref('5V Type-C 输入的锂电池充电板，充电电流 800mA，带充电指示与呼吸灯');
const providers = ref<ProviderStatus[]>([]);
const provider = ref('');
const extracting = ref(false);
const generating = ref(false);
const revising = ref(false);
const addingCap = ref(false);

const spec = ref<CircuitSpec>({
  name: '锂电池 Type-C 充电 + 555 呼吸灯',
  inputVoltage: 5,
  batteryNominalVoltage: 3.7,
  chargeCurrentMa: 800,
  chargeIndicator: true,
  breathIndicator: true,
  pcbLayers: 2,
});

const generated = ref<GenerationSummary | null>(null);
const revised = ref<ReviseSummary | null>(null);

const designator = ref('R1');
const value = ref('1.5k');

const configuredProviders = computed(() => providers.value.filter((item) => item.configured));

async function loadProviders(): Promise<void> {
  try {
    providers.value = await listProviders(auth.token);
  } catch {
    providers.value = [];
  }
}

async function runExtract(): Promise<void> {
  extracting.value = true;
  try {
    const result = await extractSpec(auth.token, props.taskId, prompt.value, provider.value || undefined);
    spec.value = result;
    ElMessage.success('需求已抽取，请核对后生成');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error));
  } finally {
    extracting.value = false;
  }
}

async function runGenerate(): Promise<void> {
  generating.value = true;
  try {
    generated.value = await generateSchematic(auth.token, props.taskId, spec.value);
    revised.value = null;
    ElMessage.success(generated.value.passed ? '生成完成并通过校验' : '生成完成，但校验未通过');
    emit('done');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error));
  } finally {
    generating.value = false;
  }
}

async function runRevise(): Promise<void> {
  const projectPath = generated.value?.project.path;
  if (!projectPath) {
    ElMessage.warning('请先在本页生成一次原理图，改版需要工程落盘路径');
    return;
  }
  const baseline = generated.value?.artifacts.find((item) => item.kind === 'export_netlist')?.row.id;
  revising.value = true;
  try {
    revised.value = await reviseDesign(auth.token, props.taskId, {
      projectPath,
      documentUuid: generated.value?.project.pageUuid,
      changes: [{ designator: designator.value.trim(), value: value.value.trim() }],
      ...(baseline ? { baselineArtifactId: baseline } : {}),
    });
    ElMessage.success('改版已应用');
    emit('done');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error));
  } finally {
    revising.value = false;
  }
}

async function runAddCap(): Promise<void> {
  const projectPath = generated.value?.project.path;
  if (!projectPath) {
    ElMessage.warning('请先生成原理图');
    return;
  }
  const baseline = generated.value?.artifacts.find((item) => item.kind === 'export_netlist')?.row.id;
  addingCap.value = true;
  try {
    revised.value = await reviseDesign(auth.token, props.taskId, {
      projectPath,
      documentUuid: generated.value?.project.pageUuid,
      changes: [],
      additions: [{
        search: 'CAP 100NF 0603', designator: 'C4', value: '100nF', x: 4800, y: 10500,
        maxPins: 2, netByPin: { '#1': 'BAT+', '#2': 'GND' },
      }],
      ...(baseline ? { baselineArtifactId: baseline } : {}),
    });
    ElMessage.success(revised.value.passed ? '去耦电容已新增并通过复验' : '电容已写入，但复验未通过');
    emit('done');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error));
  } finally {
    addingCap.value = false;
  }
}

onMounted(() => void loadProviders());
</script>

<template>
  <el-card shadow="never" class="console">
    <template #header>
      <div class="header">
        <span>设计操作台</span>
        <div class="providers">
          <el-tag v-for="item in providers" :key="item.name" size="small" :type="item.configured ? 'success' : 'info'">
            {{ item.name }}{{ item.configured ? '' : '（未配密钥）' }}
          </el-tag>
        </div>
      </div>
    </template>

    <el-form label-width="96px" size="small">
      <el-form-item label="需求描述">
        <el-input v-model="prompt" type="textarea" :rows="2" placeholder="用一句话描述电路需求" />
      </el-form-item>
      <el-form-item label="模型供应商">
        <el-select v-model="provider" clearable placeholder="默认取第一个已配置的" style="width: 220px">
          <el-option v-for="item in configuredProviders" :key="item.name" :label="`${item.name} · ${item.model}`" :value="item.name" />
        </el-select>
        <el-button class="gap" :loading="extracting" @click="runExtract">用大模型抽取需求</el-button>
      </el-form-item>

      <el-form-item label="电路需求">
        <div class="spec-grid">
          <el-input v-model="spec.name" placeholder="项目名称" />
          <el-input-number v-model="spec.inputVoltage" :min="4.5" :max="5.5" :step="0.1" :precision="1" controls-position="right" />
          <el-input-number v-model="spec.batteryNominalVoltage" :min="3" :max="4.2" :step="0.1" :precision="1" controls-position="right" />
          <el-input-number v-model="spec.chargeCurrentMa" :min="50" :max="1000" :step="50" controls-position="right" />
          <el-checkbox v-model="spec.chargeIndicator">充电指示</el-checkbox>
          <el-checkbox v-model="spec.breathIndicator">呼吸灯</el-checkbox>
        </div>
      </el-form-item>
      <el-form-item>
        <el-button type="primary" :loading="generating" @click="runGenerate">生成原理图并校验</el-button>
      </el-form-item>
    </el-form>

    <el-descriptions v-if="generated" :column="3" border size="small" class="result">
      <el-descriptions-item label="判定">
        <el-tag :type="generated.passed ? 'success' : 'danger'" size="small">{{ generated.passed ? 'PASS' : 'FAIL' }}</el-tag>
      </el-descriptions-item>
      <el-descriptions-item label="器件 / 网络">{{ generated.components }} / {{ generated.netCount }}</el-descriptions-item>
      <el-descriptions-item label="耗时">{{ generated.durationMs }} ms</el-descriptions-item>
      <el-descriptions-item label="ERC">{{ generated.erc.ok ? '通过' : '失败' }}</el-descriptions-item>
      <el-descriptions-item label="网表检查">{{ generated.netcheck?.ok ? '通过' : '未通过/未执行' }}</el-descriptions-item>
      <el-descriptions-item label="工程路径">
        <code class="path">{{ generated.project.path ?? '未取得' }}</code>
      </el-descriptions-item>
    </el-descriptions>

    <el-divider v-if="generated" />

    <el-form v-if="generated" label-width="96px" size="small" class="revise">
      <el-form-item label="改版">
        <el-input v-model="designator" placeholder="位号，如 R1" style="width: 120px" />
        <el-input v-model="value" placeholder="新值，如 1.5k" style="width: 140px" class="gap" />
        <el-button type="primary" :loading="revising" @click="runRevise">应用改版</el-button>
        <el-button :loading="addingCap" @click="runAddCap">新增 C4 去耦电容</el-button>
      </el-form-item>
    </el-form>

    <el-descriptions v-if="revised" :column="2" border size="small" class="result">
      <el-descriptions-item label="复验判定">
        <el-tag :type="revised.passed ? 'success' : 'danger'" size="small">{{ revised.passed ? 'PASS' : 'FAIL' }}</el-tag>
      </el-descriptions-item>
      <el-descriptions-item label="已改动">
        <span v-for="item in revised.applied" :key="item.designator">
          {{ item.designator }}：{{ item.before }} → {{ item.after }}
        </span>
      </el-descriptions-item>
      <el-descriptions-item label="网表差异">{{ revised.diff?.diff.summary.changeCount ?? '-' }} 处</el-descriptions-item>
      <el-descriptions-item label="新增元件">
        {{ revised.added.map((item) => `${item.designator}（${item.pins.length} 引脚）`).join('、') || '无' }}
      </el-descriptions-item>
      <el-descriptions-item label="锁定项校验">
        <el-tag :type="revised.verify?.ok ? 'success' : 'danger'" size="small">
          {{ revised.verify?.ok ? (revised.verify.checkedCount > 0 ? `${revised.verify.checkedCount} 项通过` : '无锁定项') : `冲突 ${revised.verify?.conflicts.length ?? 0} 项` }}
        </el-tag>
      </el-descriptions-item>
    </el-descriptions>
  </el-card>
</template>

<style scoped>
.console {
  border-radius: 12px;
}

.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.providers {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.spec-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  width: 100%;
}

.gap {
  margin-left: 10px;
}

.result {
  margin-top: 8px;
}

.path {
  font-size: 12px;
  word-break: break-all;
}

.revise {
  margin-bottom: 4px;
}
</style>
