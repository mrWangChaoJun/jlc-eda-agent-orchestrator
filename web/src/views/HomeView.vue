<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { useRouter } from 'vue-router';
import { apiFetch } from '@/api/client';
import { useAuthStore } from '@/stores/auth';

interface HealthData {
  service: string;
  uptimeSeconds: number;
  nodeVersion: string;
  checkedAt: string;
}

const auth = useAuthStore();
const router = useRouter();
const health = ref<HealthData | null>(null);
const healthError = ref('');

async function loadHealth(): Promise<void> {
  try {
    health.value = await apiFetch<HealthData>('/health');
    healthError.value = '';
  } catch {
    health.value = null;
    healthError.value = '后端未连通（请确认 server 已启动在 3001 端口）';
  }
}

function logout(): void {
  auth.logout();
  ElMessage.success('已退出登录');
  void router.push({ name: 'login' });
}

onMounted(() => {
  void auth.fetchMe().catch(() => undefined);
  void loadHealth();
});
</script>

<template>
  <div class="home">
    <header class="topbar">
      <div class="brand">
        <strong>JLC EDA Agent</strong>
        <span>多模型硬件设计编排</span>
      </div>
      <div class="account">
        <span>{{ auth.user?.email ?? '已登录' }}</span>
        <el-tag size="small" type="info">{{ auth.user?.role ?? 'member' }}</el-tag>
        <el-button size="small" type="primary" @click="router.push({ name: 'tasks' })">任务与证据</el-button>
        <el-button size="small" @click="logout">退出</el-button>
      </div>
    </header>

    <main class="content">
      <el-row :gutter="16">
        <el-col :span="12">
          <el-card shadow="never" class="panel">
            <template #header>后端连通性</template>
            <el-alert v-if="healthError" :title="healthError" type="error" :closable="false" show-icon />
            <template v-else-if="health">
              <el-descriptions :column="1" border size="small">
                <el-descriptions-item label="服务">{{ health.service }}</el-descriptions-item>
                <el-descriptions-item label="Node">{{ health.nodeVersion }}</el-descriptions-item>
                <el-descriptions-item label="运行时长">{{ health.uptimeSeconds }} 秒</el-descriptions-item>
                <el-descriptions-item label="检查时间">{{ health.checkedAt }}</el-descriptions-item>
              </el-descriptions>
            </template>
            <el-skeleton v-else :rows="4" animated />
            <el-button class="retry" size="small" @click="loadHealth">重新检测</el-button>
          </el-card>
        </el-col>

        <el-col :span="12">
          <el-card shadow="never" class="panel">
            <template #header>当前技术栈</template>
            <ul class="stack">
              <li>前端：Vue 3 + Element Plus + TypeScript + SCSS（Vite）</li>
              <li>后端：Express + TypeScript + Drizzle ORM（Postgres）</li>
              <li>鉴权：自建账号体系（scrypt 口令散列 + JWT）</li>
              <li>编排：LangGraph Agent Server（待接入）</li>
            </ul>
          </el-card>
        </el-col>
      </el-row>
    </main>
  </div>
</template>

<style scoped>
.home {
  min-height: 100%;
  display: flex;
  flex-direction: column;
}

.topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 24px;
  border-bottom: 1px solid var(--el-border-color);
}

.brand {
  display: flex;
  align-items: baseline;
  gap: 10px;
}

.brand span {
  font-size: 12px;
  color: var(--el-text-color-regular);
}

.account {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13px;
}

.content {
  flex: 1;
  padding: 24px;
}

.panel {
  border-radius: 12px;
}

.retry {
  margin-top: 12px;
}

.stack {
  margin: 0;
  padding-left: 18px;
  line-height: 2;
  font-size: 13px;
}
</style>
