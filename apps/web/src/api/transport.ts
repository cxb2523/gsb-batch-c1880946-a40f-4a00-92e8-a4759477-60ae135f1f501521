import axios from 'axios';

export function createTransport() {
  return axios.create({
    baseURL: import.meta.env.VITE_API_BASE_URL || `${import.meta.env.BASE_URL}api/v1`,
    timeout: 8000,
  });
}
