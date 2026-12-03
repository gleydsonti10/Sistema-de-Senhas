import { ErroNegocio } from './erros.js';

export function texto(v, campo, { min = 1, max = 80, opcional = false } = {}) {
  if ((v === undefined || v === null || v === '') && opcional) return null;
  if (typeof v !== 'string') throw new ErroNegocio(400, `${campo} é obrigatório`);
  const t = v.trim();
  if (t.length < min || t.length > max) {
    throw new ErroNegocio(400, `${campo} deve ter entre ${min} e ${max} caracteres`);
  }
  return t;
}

export function inteiro(v, campo, { min = 0, max = Number.MAX_SAFE_INTEGER, opcional = false } = {}) {
  if ((v === undefined || v === null || v === '') && opcional) return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new ErroNegocio(400, `${campo} deve ser um número inteiro entre ${min} e ${max}`);
  }
  return n;
}

export function booleano(v, padrao = 1) {
  if (v === undefined || v === null) return padrao;
  return v === true || v === 1 || v === '1' || v === 'true' ? 1 : 0;
}

export function dataISO(v, campo) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    throw new ErroNegocio(400, `${campo} deve estar no formato AAAA-MM-DD`);
  }
  return v;
}
