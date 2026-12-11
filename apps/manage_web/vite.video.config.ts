// Chạy web trên CSDL quay video (scripts/run_video_demo_api.py, cổng 8110) song song bản đang dev.
import { defineConfig, mergeConfig } from 'vite';
import base from './vite.config';

export default mergeConfig(base, defineConfig({
  server: { port: 5184, proxy: { '/api': { target: 'http://127.0.0.1:8110', headers: { origin: 'http://127.0.0.1:5174' } } } },
}));
