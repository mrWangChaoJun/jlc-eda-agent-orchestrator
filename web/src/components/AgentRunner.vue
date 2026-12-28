<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import {
  agentFailureOf,
  downloadArtifact,
  formatBytes,
  listArtifacts,
  listProviders,
  listSteps,
  runAgent,
  type AgentFailureDetail,
  type AgentRunResult,
  type ArtifactRow,
  type ProviderStatus,
  type TaskStepRow,
} from '@/api/tasks';
import { useAuthStore } from '@/stores/auth';

// Agent 主流程面板：一句话需求 → 五个阶段 → 结果与验收表。
// 进度不靠前端假造：每一步都来自 /tasks/:id/steps（recordStep 写库），失败也会显示卡在哪一阶段。
const props = defineProps<{ taskId: string; autorun?: boolean }>();
const emit = defineEmits<{ (event: 'done'): void }>();

const auth = useAuthStore();

const STAGE_LABELS: Record<string, string> = {
  intake: '解析需求与供应商',
  spec_extract: '大模型抽取需求',
  spec_check: '需求完整性校验',
  generate_sch: '生成原理图并自检',
  report: '生成验收表',
};

const prompt = ref('5V Type-C 输入的锂电池充电板，充电电流 800mA，带充电指示与呼吸灯');
const providers = ref<ProviderStatus[]>([]);
const provider = ref('');
const running = ref(false);
const liveSteps = ref<TaskStepRow[]>([]);
const result = ref<AgentRunResult | null>(null);
const artifacts = ref<ArtifactRow[]>([]);
const failureText = ref('');
// 失败不只给一句错误：服务端会带上 nextAction，前端照实展示"该改什么"，不自己编文案。
const failure = ref<AgentFailureDetail | null>(null);

let timer: number | undefined;

const configuredProviders = computed(() => providers.value.filter((item) => item.configured));
const canRun = computed(() => !running.value && prompt.value.trim().length > 0 && configuredProviders.value.length > 0);

function labelOf(node: string): string {
  return STAGE_LABELS[node] ?? node;
}

function durationOf(step: TaskStepRow): number {
  const start = new Date(step.startedAt).getTime();
  const end = step.endedAt ? new Date(step.endedAt).getTime() : Date.now();
  return Math.max(0, end - start);
}

function stepIcon(status: TaskStepRow['status']): 'success' | 'danger' | 'primary' {
  return status === 'succeeded' ? 'success' : status === 'failed' ? 'danger' : 'primary';
}

async function loadProviders(): Promise<void> {
  try {
    providers.value = await listProviders(auth.token);
  } catch {
    providers.value = [];
  }
}

async function refreshSteps(baseline: Set<string>): Promise<void> {
  try {
    const rows = await listSteps(auth.token, props.taskId);
    liveSteps.value = rows.filter((row) => !baseline.has(row.id));
  } catch {
    // 轮询失败不打断主流程，下一轮会再试。
  }
}

async function run(): Promise<void> {
  const baseline = new Set((await listSteps(auth.token, props.taskId)).map((row) => row.id));
  liveSteps.value = [];
  result.value = null;
  artifacts.value = [];
  failureText.value = '';
  failure.value = null;
  running.value = true;
  timer = window.setInterval(() => void refreshSteps(baseline), 1200);

  try {
    result.value = await runAgent(auth.token, props.taskId, prompt.value, provider.value || undefined);
    artifacts.value = await listArtifacts(auth.token, props.taskId);
    ElMessage[result.value.passed ? 'success' : 'warning'](
      result.value.passed ? 'Agent 全流程通过' : 'Agent 跑完，但自检未通过（见下方阶段与检查）',
    );
    emit('done');
  } catch (error) {
    failureText.value = error instanceof Error ? error.message : String(error);
    failure.value = agentFailureOf(error);
    ElMessage.error(failureText.value);
    emit('done');
  } finally {
    if (timer !== undefined) window.clearInterval(timer);
    timer = undefined;
    await refreshSteps(baseline);
    running.value = false;
  }
}

async function download(artifact: ArtifactRow): Promise<void> {
  try {
    await downloadArtifact(auth.token, props.taskId, artifact);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error));
  }
}

onMounted(async () => {
  await loadProviders();
  // 从任务列表"新建并运行 Agent"进来时自动开跑；没有已配置的供应商就停在原地等用户处理。
  if (props.autorun && canRun.value) void run();
});
onBeforeUnmount(() => {
  if (timer !== undefined) window.clearInterval(timer);
});
</script>

<template>
  <el-card shadow="never" class="agent">
    <template #header>
      <div class="header">
        <span>Agent 运行</span>
        <div class="providers">
          <el-tag v-for="item in providers" :key="item.name" size="small" :type="item.configured ? 'success' : 'info'">
            {{ item.name }}{{ item.configured ? '' : '（未配密钥）' }}
          </el-tag>
        </div>
      </div>
    </template>

    <el-form label-width="96px" size="small">
      <el-form-item label="电路需求">
        <el-input v-model="prompt" type="textarea" :rows="2" placeholder="一句话描述电路需求，例如：5V Type-C 输入，800mA 给 3.7V 锂电池充电，带充电指示与呼吸灯" />
      </el-form-item>
      <el-form-item label="模型供应商">
        <el-select v-model="provider" clearable placeholder="默认取第一个已配置的" style="width: 240px">
          <el-option v-for="item in configuredProviders" :key="item.name" :label="`${item.name} · ${item.model}`" :value="item.name" />
        </el-select>
        <el-button class="gap" type="primary" :loading="running" :disabled="!canRun" @click="run">
          {{ running ? 'Agent 运行中…' : '运行 Agent' }}
        </el-button>
        <span v-if="configuredProviders.length === 0" class="hint">没有已配置的供应商：先在 server/.env 配置 QWEN_API_KEY</span>
      </el-form-item>
    </el-form>

    <el-alert v-if="failureText" :title="failureText" type="error" :closable="false" show-icon class="block">
      <template v-if="failure" #default>
        <div class="next-action">
          <div>
            <span class="label">下一步：</span>{{ failure.nextAction.hint }}
          </div>
          <div v-if="failure.nextAction.fields && failure.nextAction.fields.length > 0" class="fields">
            <span class="label">缺少字段：</span>
            <el-tag v-for="field in failure.nextAction.fields" :key="field" size="small" type="warning">{{ field }}</el-tag>
          </div>
          <div class="codes">错误码：{{ failure.code }} · 动作：{{ failure.nextAction.action }}</div>
        </div>
      </template>
    </el-alert>

    <div v-if="liveSteps.length > 0" class="timeline">
      <el-timeline>
        <el-timeline-item
          v-for="step in liveSteps"
          :key="step.id"
          :type="stepIcon(step.status)"
          :timestamp="`${labelOf(step.node)} · ${durationOf(step)} ms`"
        >
          <div class="step">
            <el-tag size="small" :type="step.status === 'succeeded' ? 'success' : step.status === 'failed' ? 'danger' : 'info'">
              {{ step.status }}
            </el-tag>
            <span v-if="step.errorCode" class="err">错误码：{{ step.errorCode }}</span>
            <span v-if="step.errorMessage" class="msg">{{ step.errorMessage }}</span>
          </div>
        </el-timeline-item>
      </el-timeline>
    </div>

    <el-descriptions v-if="result" :column="3" border size="small" class="block">
      <el-descriptions-item label="判定">
        <el-tag :type="result.passed ? 'success' : 'danger'" size="small">{{ result.passed ? 'PASS' : 'FAIL' }}</el-tag>
      </el-descriptions-item>
      <el-descriptions-item label="供应商 / 模型">{{ result.provider }} · {{ result.model }}</el-descriptions-item>
      <el-descriptions-item label="总耗时">{{ result.durationMs }} ms</el-descriptions-item>
      <el-descriptions-item label="器件 / 网络">{{ result.summary.components }} / {{ result.summary.netCount }}</el-descriptions-item>
      <el-descriptions-item label="ERC">{{ result.summary.erc.ok ? '通过' : '失败' }}</el-descriptions-item>
      <el-descriptions-item label="网表检查">{{ result.summary.netcheck?.ok ? '通过' : '未通过/未执行' }}</el-descriptions-item>
      <el-descriptions-item label="工程路径" :span="3">
        <code class="path">{{ result.summary.project.path ?? '未取得' }}</code>
      </el-descriptions-item>
    </el-descriptions>

    <el-table v-if="artifacts.length > 0" :data="artifacts" size="small" class="block">
      <el-table-column prop="kind" label="产物" width="150" />
      <el-table-column prop="fileName" label="文件名" min-width="220" />
      <el-table-column label="大小" width="100">
        <template #default="{ row }">{{ formatBytes(row.size) }}</template>
      </el-table-column>
      <el-table-column label="sha256" width="120">
        <template #default="{ row }"><code>{{ row.sha256.slice(0, 8) }}</code></template>
      </el-table-column>
      <el-table-column label="操作" width="80">
        <template #default="{ row }">
          <el-button link type="primary" @click="download(row)">下载</el-button>
        </template>
      </el-table-column>
    </el-table>

    <el-collapse v-if="result" class="block">
      <el-collapse-item title="验收表（服务端生成，可核对）" name="acceptance">
        <pre class="markdown">{{ result.acceptance.markdown }}</pre>
      </el-collapse-item>
    </el-collapse>
  </el-card>
</template>

<style scoped>
.agent {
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

.gap {
  margin-left: 10px;
}

.hint {
  margin-left: 10px;
  font-size: 12px;
  color: var(--el-color-warning);
}

.block {
  margin-top: 10px;
}

.next-action {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
  line-height: 1.6;
}

.next-action .label {
  font-weight: 600;
}

.next-action .fields {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.next-action .codes {
  color: var(--el-text-color-secondary);
}

.timeline {
  margin-top: 6px;
}

.step {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13px;
}

.err {
  color: var(--el-color-danger);
}

.msg {
  color: var(--el-text-color-regular);
}

.path {
  font-size: 12px;
  word-break: break-all;
}

.markdown {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
