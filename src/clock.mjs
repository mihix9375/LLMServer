export function getHarnessClock(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const jst = new Date(d.getTime() + (9 * 60 + d.getTimezoneOffset()) * 60000);
  const pad = n => String(n).padStart(2, '0');
  const yyyy = jst.getFullYear();
  const mm = pad(jst.getMonth() + 1);
  const dd = pad(jst.getDate());
  const hh = pad(jst.getHours());
  const min = pad(jst.getMinutes());
  const ss = pad(jst.getSeconds());
  const dateStr = `${yyyy}-${mm}-${dd}`;
  const timeStr = `${hh}:${min}:${ss}`;
  return {
    iso: d.toISOString(),
    date: dateStr,
    time: timeStr,
    timezone: 'Asia/Tokyo',
    display: `${dateStr} ${timeStr} JST`
  };
}

export function getTodayJstDate(date = new Date()) {
  return getHarnessClock(date).date;
}
