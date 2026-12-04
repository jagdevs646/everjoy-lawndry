import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({ plugins: [react()], build: { rolldownOptions: { input: ['index.html', 'download.html', 'guide/students.html', 'guide/staff.html'] } }, server: { port: 5173, proxy: { '/api': 'http://localhost:3001', '/uploads': 'http://localhost:3001', '/download/': 'http://localhost:3001' } } });
