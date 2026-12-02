import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Dev: proxy API calls to the local backend. Prod (Vercel): set VITE_API_URL.
export default defineConfig({
    plugins: [react()],
    server: {
        proxy: { '/api': process.env.VITE_API_URL || 'http://localhost:4000' },
    },
});
