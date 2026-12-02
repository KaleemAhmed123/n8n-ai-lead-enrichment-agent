// Thin API client. VITE_API_URL points at the backend in prod; dev uses the Vite proxy.
const BASE = import.meta.env.VITE_API_URL || '';
const password = () => localStorage.getItem('appPassword') || '';

async function req(path, opts = {}) {
    const res = await fetch(BASE + path, {
        ...opts,
        headers: { ...(opts.headers || {}), 'x-app-password': password() },
    });
    if (!res.ok) {
        const msg = await res.json().catch(() => ({}));
        throw Object.assign(new Error(msg.error || res.statusText), { status: res.status });
    }
    return res.status === 204 ? null : res.json();
}

export const api = {
    listPackages: () => req('/api/packages'),
    providers: () => req('/api/providers'),
    getPackage: (id) => req('/api/packages/' + id),
    createPackage: (body) =>
        req('/api/packages', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        }),
    upload: (id, file) => {
        const fd = new FormData();
        fd.append('file', file);
        return req(`/api/packages/${id}/upload`, { method: 'POST', body: fd });
    },
    run: (id) => req(`/api/packages/${id}/run`, { method: 'POST' }),
    results: (id) => req(`/api/packages/${id}/results`),
};
