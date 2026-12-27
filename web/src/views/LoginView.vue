<script setup lang="ts">
import { reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { useRouter } from 'vue-router';
import { ApiError } from '@/api/client';
import { useAuthStore } from '@/stores/auth';

const auth = useAuthStore();
const router = useRouter();
const mode = ref<'login' | 'register'>('login');
const submitting = ref(false);
const form = reactive({ email: '', password: '' });

async function submit(): Promise<void> {
  if (!form.email || !form.password) {
    ElMessage.warning('请填写邮箱与密码');
    return;
  }
  submitting.value = true;
  try {
    if (mode.value === 'login') {
      await auth.login(form.email, form.password);
    } else {
      await auth.register(form.email, form.password);
    }
    ElMessage.success(mode.value === 'login' ? '登录成功' : '注册成功');
    await router.push({ name: 'home' });
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '请求失败，请稍后重试');
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div class="login-page">
    <el-card class="login-card" shadow="never">
      <template #header>
        <div class="login-header">
          <h1>JLC EDA Agent</h1>
          <p>多模型硬件设计编排平台</p>
        </div>
      </template>

      <el-form label-position="top" @submit.prevent="submit">
        <el-form-item label="邮箱">
          <el-input v-model="form.email" placeholder="you@example.com" autocomplete="username" />
        </el-form-item>
        <el-form-item label="密码">
          <el-input
            v-model="form.password"
            type="password"
            show-password
            placeholder="至少 8 位"
            autocomplete="current-password"
          />
        </el-form-item>
        <el-button class="submit" type="primary" native-type="submit" :loading="submitting">
          {{ mode === 'login' ? '登录' : '注册' }}
        </el-button>
        <el-button link type="primary" class="switch" @click="mode = mode === 'login' ? 'register' : 'login'">
          {{ mode === 'login' ? '没有账号？去注册' : '已有账号？去登录' }}
        </el-button>
      </el-form>
    </el-card>
  </div>
</template>

<style scoped>
.login-page {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 100%;
  padding: 24px;
}

.login-card {
  width: 360px;
  border-radius: 12px;
  border: 1px solid var(--el-border-color);
}

.login-header h1 {
  margin: 0;
  font-size: 20px;
}

.login-header p {
  margin: 4px 0 0;
  font-size: 13px;
  color: var(--el-text-color-regular);
}

.submit {
  width: 100%;
  margin-top: 8px;
}

.switch {
  width: 100%;
  margin-top: 12px;
}
</style>
