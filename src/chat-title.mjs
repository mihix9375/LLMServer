export function chatTitle(value) {
  if (typeof value !== 'string') return '';
  return [...value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/gu, ' ').trim()].slice(0, 40).join('');
}
export function jobTitle(job) {
  return chatTitle(job?.title) || chatTitle(job?.goal) || '新しいチャット';
}
