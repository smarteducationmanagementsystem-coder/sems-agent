const pad = (value) => String(value).padStart(2, "0");

/** "YYYY-MM-DDTHH:mm:ss" from the date's own local clock, which is how every machine here shows time. */
function localIso(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** First day of last month, "YYYY-MM-DD". SEMS only keeps this month and last month, so older punches are not sent. */
function keptSince(now = new Date()) {
  const first = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  return `${first.getFullYear()}-${pad(first.getMonth() + 1)}-01`;
}

function offsetLabel(date = new Date()) {
  const minutes = -date.getTimezoneOffset();
  const sign = minutes >= 0 ? "+" : "-";
  const abs = Math.abs(minutes);
  return `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

module.exports = { localIso, keptSince, offsetLabel, pad };
