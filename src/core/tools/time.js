// get_time: local ISO time with offset, weekday and the time zone's plain name.
const pad = n => String(n).padStart(2, '0');

function localIso(d) {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const a = Math.abs(off);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

// "Central Standard Time", never the IANA id: from "America/Chicago" the model told a user elsewhere in the zone it was
// "here in Chicago" (2026-12-07). The home city is in the user section; the zone id is not a location.
function zoneName(d = new Date()) {
  const part = new Intl.DateTimeFormat('en-US', { timeZoneName: 'long' }).formatToParts(d).find(x => x.type === 'timeZoneName');
  return part ? part.value : 'local time';
}

const timeTool = {
  name: 'get_time',
  volatile: true,
  hint: 'get_time: the current time if the Now line at the end of the message is not enough.',
  description: 'Get the current local date, time, weekday and time zone.',
  params: { type: 'object', properties: {}, additionalProperties: false },
  async run() {
    const d = new Date();
    const weekday = d.toLocaleDateString('en-US', { weekday: 'long' });
    return `${localIso(d)} ${weekday} (${zoneName(d)})`;
  },
};

module.exports = { timeTool, localIso, zoneName };
