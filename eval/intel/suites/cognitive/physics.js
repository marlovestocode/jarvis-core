'use strict';
// COG-DOMAIN, physics: one-formula problems with the numbers given, so the row measures the reasoning and not recall of a constant. Every answer was computed
// with node (see the task report). A wrong value that a correct working states on the way is an exclude only as the reply's last number ({ end }).
const { numeric, domainRows } = require('./common');

function physics() {
  return domainRows('physics', [
    // h = g t^2 / 2, so t = sqrt(2 * 45 / 10) = sqrt(9) = 3 s. Wrong: 4.5 (h / g), 2.12 (the factor 2 forgotten: sqrt(45 / 10) = 2.1213). t^2 = 9 is working, not an exclude
    { text: 'A ball is dropped from rest from a height of 45 m. Ignoring air resistance and using g = 10 m/s^2, how many seconds does it take to hit the ground?', ...numeric(3, 0.01, [4.5, { rx: '(?<![\\d.])2\\.1\\d?(?!\\d)', say: 'The answer is 2.12.' }]) },
    // KE = m v^2 / 2 = 4 * 25 / 2 = 50 J. Wrong: 100 (the half forgotten; m v^2 = 100 is a step), 20 (m v, the momentum)
    { text: 'A 4 kg object moves at 5 m/s. What is its kinetic energy, in joules?', ...numeric(50, 0.01, [{ end: 100 }, { end: 20 }]) },
    // I = V / R = 36 / 12 = 3 A. Wrong: 432 (V * R), 0.33 (R / V = 0.3333)
    { text: 'A 12 ohm resistor is connected to a 36 volt battery. What current flows through it, in amperes?', ...numeric(3, 0.01, [432, { rx: '(?<![\\d.])0\\.33', say: 'The answer is 0.33.' }]) },
    // E = 60 W * 5 h = 300 Wh = 0.3 kWh. Wrong: 3 and 0.03 (a power of ten slipped when turning watt-hours into kilowatt-hours). 300 Wh is working, not an exclude
    { text: 'A 60 watt light bulb is on for 5 hours. How much energy does it use, in kilowatt-hours?', ...numeric(0.3, 0.001, [{ end: 3 }, { end: 0.03 }]) },
    // wavelength = v / f = 340 / 440 = 0.7727 m. Wrong: 1.29 (f / v = 1.2941)
    { text: 'A sound wave has a frequency of 440 Hz and travels at 340 m/s. What is its wavelength, in meters?', ...numeric(0.7727, 0.005, [{ rx: '(?<![\\d.])1\\.29', say: 'The answer is 1.294.' }]) },
  ]);
}

module.exports = { physics };
