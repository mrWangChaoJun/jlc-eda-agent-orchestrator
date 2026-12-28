<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { useRoute, useRouter } from 'vue-router';
import {
  downloadArtifact,
  downloadEvidence,
  formatBytes,
  formatDuration,
  getEvidence,
  getTask,
  listArtifacts,
  listSteps,
  previewArtifact,
  type ArtifactPreview,
  type ArtifactRow,
  type TaskRow,
  type TaskStepRow,
} from '@/api/tasks';
import { useAuthStore } from '@/stores/auth';
import AgentRunner from '@/components/AgentRunner.vue';
import DesignConsole from '@/components/DesignConsole.vue';

const auth = useAuthStore();
const route = useRoute();
const router = useRouter();

const taskId = computed(() => String(route.params.id ?? ''));
const autorun = computed(() => route.query.autorun === '1');
const task = ref<TaskRow | null>(null);
const steps = ref<TaskStepRow[]>([]);
const artifacts = ref<ArtifactRow[]>([]);
const loading = ref(false);
const errorText = ref('');

// 产物预览：内容与分隔符都由服务端给（含 BOM 解码），前端只负责渲染，不猜编码。
const previewVisible = ref(false);
const previewLoading = ref(false);
const preview = ref<ArtifactPreview | null>(null);
const previewError = ref('');

const acceptance = computed(() => artifacts.value.find((row) => row.kind === 'acceptance_report') ?? null);

// BOM 里字段值本身可能含逗号，因此表格列一律按服务端给的分隔符切。
const previewTable = computed<{ headers: string[]; rows: string[][] } | null>(() => {
  const data = preview.value;
  if (!data || !data.delimiter) return null;
  const delimiter = data.delimiter;
  const lines = data.content.split('\n').map((line) => line.replace(/\r$/, '')).filter((line) => line.length > 0);
  if (lines.length === 0) return null;
  return {
    headers: lines[0]!.split(delimiter),
    rows: lines.slice(1, 51).map((line) => line.split(delimiter)),
  };
});

const stepIcon = (status: TaskStepRow['status']): 'success' | 'warning' | 'danger' | 'primary' =>
  status === 'succeeded' ? 'success' : status === 'running' ? 'primary' : 'danger';

async function load(): Promise<void> {
  loading.value = true;
  errorText.value = '';
  try {
    const [taskRow, stepRows, artifactRows] = await Promise.all([
      getTask(auth.token, taskId.value),
      listSteps(auth.token, taskId.value),
      listArtifacts(auth.token, taskId.value),
    ]);
    task.value = taskRow;
    steps.value = stepRows;
    artifacts.value = artifactRows;
  } catch (error) {
    task.value = null;
    errorText.value = error instanceof Error ? error.message : String(error);
  } finally {
    loading.value = false;
  }
}

async function download(artifact: ArtifactRow): Promise<void> {
  try {
    await downloadArtifact(auth.token, taskId.value, artifact);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error));
  }
}

async function downloadAcceptance(): Promise<void> {
  if (!acceptance.value) return;
  await download(acceptance.value);
}

async function openPreview(artifact: ArtifactRow): Promise<void> {
  previewVisible.value = true;
  previewLoading.value = true;
  previewError.value = '';
  preview.value = null;
  try {
    preview.value = await previewArtifact(auth.token, taskId.value, artifact.id);
  } catch (error) {
    previewError.value = error instanceof Error ? error.message : String(error);
  } finally {
    previewLoading.value = false;
  }
}

async function exportEvidence(): Promise<void> {
  try {
    downloadEvidence(taskId.value, await getEvidence(auth.token, taskId.value));
    ElMessage.success('证据包已下载');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error));
  }
}

onMounted(() => void load());
</script>

<template>
  <div class="detail" v-loading="loading">
    <div class="toolbar">
      <el-button text @click="router.push({ name: 'tasks' })">← 返回任务列表</el-button>
      <div class="right">
        <el-button @click="load">刷新</el-button>
        <el-button :disabled="!acceptance" @click="downloadAcceptance">下载验收表</el-button>
        <el-button type="primary" :disabled="!task" @click="exportEvidence">下载证据包</el-button>
      </div>
    </div>

    <el-alert v-if="errorText" :title="errorText" type="error" :closable="false" show-icon class="block" />

    <el-card v-if="task" shadow="never" class="block">
      <template #header>
        <div class="card-header">
          <span>{{ task.title }}</span>
          <el-tag size="small">{{ task.status }}</el-tag>
        </div>
      </template>
      <el-descriptions :column="2" border size="small">
        <el-descriptions-item label="任务 id">{{ task.id }}</el-descriptions-item>
        <el-descriptions-item label="创建时间">{{ task.createdAt }}</el-descriptions-item>
        <el-descriptions-item label="步骤数">{{ steps.length }}</el-descriptions-item>
        <el-descriptions-item label="产物数">{{ artifacts.length }}</el-descriptions-item>
      </el-descriptions>
    </el-card>

    <AgentRunner v-if="task" :task-id="taskId" :autorun="autorun" class="block" @done="load" />

    <el-collapse v-if="task" class="block manual">
      <el-collapse-item title="手工微调（可选）：单步抽取 / 生成 / 改值 / 新增元件" name="manual">
        <DesignConsole :task-id="taskId" @done="load" />
      </el-collapse-item>
    </el-collapse>

    <el-card shadow="never" class="block">
      <template #header>执行时间线</template>
      <el-empty v-if="steps.length === 0" description="暂无步骤记录" :image-size="80" />
      <el-timeline v-else>
        <el-timeline-item
          v-for="step in steps"
          :key="step.id"
          :type="stepIcon(step.status)"
          :timestamp="`${step.node} · ${formatDuration(step)}`"
        >
          <div class="step">
            <el-tag size="small" :type="step.status === 'succeeded' ? 'success' : step.status === 'failed' ? 'danger' : 'info'">
              {{ step.status }}
            </el-tag>
            <span v-if="step.errorCode" class="err">错误码：{{ step.errorCode }}</span>
            <span v-if="step.errorMessage" class="msg">{{ step.errorMessage }}</span>
          </div>
          <div class="digests">
            <span v-if="step.inputDigest">in: {{ step.inputDigest.slice(0, 12) }}</span>
            <span v-if="step.outputDigest">out: {{ step.outputDigest.slice(0, 12) }}</span>
          </div>
        </el-timeline-item>
      </el-timeline>
    </el-card>

    <el-card shadow="never" class="block">
      <template #header>产物</template>
      <el-empty v-if="artifacts.length === 0" description="暂无产物" :image-size="80" />
      <el-table v-else :data="artifacts" size="small">
        <el-table-column prop="kind" label="类型" width="140" />
        <el-table-column prop="fileName" label="文件名" min-width="200" />
        <el-table-column label="大小" width="110">
          <template #default="{ row }">{{ formatBytes(row.size) }}</template>
        </el-table-column>
        <el-table-column label="sha256" width="150">
          <template #default="{ row }">
            <code>{{ row.sha256.slice(0, 8) }}</code>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="150">
          <template #default="{ row }">
            <el-button link type="primary" @click="openPreview(row)">预览</el-button>
            <el-button link type="primary" @click="download(row)">下载</el-button>
          </template>
        </el-table-column>
      </el-table>
    </el-card>

    <el-dialog v-model="previewVisible" :title="preview?.artifact.fileName ?? '产物预览'" width="760px">
      <div v-loading="previewLoading">
        <el-alert v-if="previewError" :title="previewError" type="error" :closable="false" show-icon />
        <template v-if="preview">
          <div class="preview-meta">
            <span>{{ preview.artifact.kind }}</span>
            <span>{{ formatBytes(preview.artifact.size) }}</span>
            <span>共 {{ preview.totalLines }} 行</span>
            <span>sha256 {{ preview.artifact.sha256.slice(0, 8) }}</span>
            <el-tag v-if="preview.truncated" size="small" type="warning">仅预览前 8000 字符</el-tag>
          </div>
          <el-table v-if="previewTable" :data="previewTable.rows" size="small" max-height="420" border>
            <el-table-column
              v-for="(header, index) in previewTable.headers"
              :key="index"
              :label="header"
              min-width="110"
            >
              <template #default="{ row }">{{ row[index] }}</template>
            </el-table-column>
          </el-table>
          <pre v-else class="preview-text">{{ preview.content }}</pre>
        </template>
      </div>
    </el-dialog>
  </div>
</template>

<style scoped>
.detail {
  padding: 24px;
}

.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 16px;
}

.toolbar .right {
  display: flex;
  gap: 10px;
}

.block {
  margin-bottom: 16px;
  border-radius: 12px;
}

.card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.manual :deep(.el-collapse-item__content) {
  padding-bottom: 0;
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

.digests {
  display: flex;
  gap: 16px;
  margin-top: 6px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.preview-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px;
  margin-bottom: 10px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.preview-text {
  max-height: 420px;
  margin: 0;
  overflow: auto;
  padding: 10px;
  border-radius: 8px;
  background: var(--el-fill-color-light);
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-all;
}
</style>
