<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { useRouter } from 'vue-router';
import { createTask, listTasks, type TaskRow } from '@/api/tasks';
import { useAuthStore } from '@/stores/auth';

const auth = useAuthStore();
const router = useRouter();
const tasks = ref<TaskRow[]>([]);
const loading = ref(false);
const creating = ref(false);
const newTitle = ref('');
const errorText = ref('');

const statusType: Record<TaskRow['status'], 'success' | 'info' | 'warning' | 'danger'> = {
  pending: 'info',
  running: 'warning',
  succeeded: 'success',
  failed: 'danger',
  aborted: 'danger',
};

function statusTag(status: TaskRow['status']): 'success' | 'info' | 'warning' | 'danger' {
  return statusType[status];
}

async function load(): Promise<void> {
  loading.value = true;
  try {
    tasks.value = await listTasks(auth.token);
    errorText.value = '';
  } catch (error) {
    errorText.value = error instanceof Error ? error.message : String(error);
  } finally {
    loading.value = false;
  }
}

async function submit(autorun = false): Promise<void> {
  const title = newTitle.value.trim();
  if (!title) {
    ElMessage.warning('请填写任务标题');
    return;
  }
  creating.value = true;
  try {
    const task = await createTask(auth.token, title);
    newTitle.value = '';
    await load();
    // 带 autorun 时详情页会直接开跑 Agent，省掉"再点一次运行"。
    void router.push({
      name: 'task-detail',
      params: { id: task.id },
      query: autorun ? { autorun: '1' } : {},
    });
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error));
  } finally {
    creating.value = false;
  }
}

function openDetail(task: TaskRow): void {
  void router.push({ name: 'task-detail', params: { id: task.id } });
}

onMounted(() => void load());
</script>

<template>
  <div class="tasks">
    <div class="toolbar">
      <div class="left">
        <el-button text @click="router.push({ name: 'home' })">← 返回控制台</el-button>
        <strong>任务</strong>
      </div>
      <div class="right">
        <el-input v-model="newTitle" placeholder="新任务标题，例如：555 呼吸灯板" style="width: 280px" />
        <el-button type="primary" :loading="creating" @click="submit()">新建任务</el-button>
        <el-button :loading="creating" @click="submit(true)">新建并运行 Agent</el-button>
        <el-button :loading="loading" @click="load">刷新</el-button>
      </div>
    </div>

    <el-alert v-if="errorText" :title="errorText" type="error" :closable="false" show-icon class="alert" />

    <el-table :data="tasks" v-loading="loading" empty-text="还没有任务" @row-click="openDetail">
      <el-table-column prop="title" label="标题" min-width="220" />
      <el-table-column label="状态" width="120">
        <template #default="{ row }">
          <el-tag :type="statusTag(row.status)" size="small">{{ row.status }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column prop="createdAt" label="创建时间" width="220" />
      <el-table-column label="操作" width="100">
        <template #default="{ row }">
          <el-button link type="primary" @click.stop="openDetail(row)">查看</el-button>
        </template>
      </el-table-column>
    </el-table>
  </div>
</template>

<style scoped>
.tasks {
  padding: 24px;
}

.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 16px;
  gap: 12px;
}

.toolbar .left,
.toolbar .right {
  display: flex;
  align-items: center;
  gap: 10px;
}

.alert {
  margin-bottom: 16px;
}
</style>
