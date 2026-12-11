const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || 'http://localhost:5000').replace(/\/$/, '');

export async function request(path, options = {}) {
  const {timeoutMs=12000,...fetchOptions}=options;
  const response = await fetch(`${API_BASE_URL}/api${path}`, {
    ...fetchOptions,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...options.headers },
    signal: fetchOptions.signal || AbortSignal.timeout(timeoutMs),
  });
  const data = await response.json();
  if (!response.ok) {
    if (response.status === 401 && !path.startsWith('/auth/')) window.dispatchEvent(new Event('metamate:auth-expired'));
    throw Object.assign(new Error(data.message || 'Request failed. Please try again.'), { status: response.status,data });
  }
  return data;
}

export const checkBackendHealth = () => request('/health');
export {API_BASE_URL};
export const listSessions = (offset = 0) => request(`/sessions?offset=${offset}&limit=50`);
export const createSession = (input) => request('/sessions', { method: 'POST', body: JSON.stringify(input) });
export const updateSessionStatus = (id, status) => request(`/sessions/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status }) });
export const getCurrentUser = () => request('/auth/me');
export const register = input => request('/auth/register', { method: 'POST', body: JSON.stringify(input) });
export const login = input => request('/auth/login', { method: 'POST', body: JSON.stringify(input) });
export const logout = () => request('/auth/logout', { method: 'POST', body: '{}' });
export const registerProduct = url => request('/products', { method: 'POST', body: JSON.stringify({ url }) });
export const listProducts = (offset = 0) => request(`/products?offset=${offset}`);
export const getProduct = id => request(`/products/${id}`);
export const updateProduct = (id, input) => request(`/products/${id}`, { method: 'PATCH', body: JSON.stringify(input) });
export const deleteProduct = id => request(`/products/${id}`, { method: 'DELETE', body: '{}' });
export const retryProduct = id => request(`/products/${id}/retry`, { method: 'POST', body: '{}' });
export const listBrowserDemos = sessionId => request(`/sessions/${sessionId}/browser-demos`);
export const startBrowserDemo = sessionId => request(`/sessions/${sessionId}/browser-demos`, { method:'POST', body:'{}' });
export const getBrowserDemo = (sessionId,id) => request(`/sessions/${sessionId}/browser-demos/${id}`);
export const cancelBrowserDemo = (sessionId,id) => request(`/sessions/${sessionId}/browser-demos/${id}/cancel`, { method:'POST', body:'{}' });
export const answerBrowserQuestion = (sessionId,id,answer) => request(`/sessions/${sessionId}/browser-demos/${id}/answers`,{method:'POST',body:JSON.stringify(answer)});
export const listChatTurns = (sessionId,offset=0) => request(`/sessions/${sessionId}/chat?offset=${offset}`);
export const getChatTurn = (sessionId,id) => request(`/sessions/${sessionId}/chat/${id}`);
export const askSessionQuestion = (sessionId,question,requestId) => request(`/sessions/${sessionId}/chat`,{method:'POST',body:JSON.stringify({question,requestId}),timeoutMs:140000});
