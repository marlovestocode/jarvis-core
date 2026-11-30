'use strict';
// COG-DOMAIN, units: conversions where the usual mistake is the wrong direction or the wrong factor. Every answer was computed with node (see the task report).
const { numeric, domainRows } = require('./common');

function units() {
  return domainRows('units', [
    // 90 km/h = 90000 m / 3600 s = 25 m/s. Wrong: multiplied by 3.6 instead of divided (324), or 90000 / 360 (250)
    { text: 'A car travels at 90 km/h. How many meters per second is that?', ...numeric(25, 0.01, [324, 250]) },
    // 5 ft 10 in = 5 * 12 + 10 = 70 in; 70 * 2.54 = 177.8 cm. Wrong: 5 ft 10 in read as 5.1 ft (5.1 * 12 * 2.54 = 155.448)
    { text: 'Convert 5 feet 10 inches to centimeters, using 2.54 cm per inch. Answer in centimeters.', ...numeric(177.8, 0.1, [{ rx: '(?<![\\d.])155\\.[45]', say: 'The answer is 155.4.' }]) },
    // 2.5 cups * 3 = 7.5 cups; 7.5 * 240 = 1800 mL. Wrong: 3 * 240 = 720 (the 2.5 forgotten), 200 (a slip in the cup size). 600 = 2.5 * 240 is working, not an exclude
    { text: 'A recipe needs 2.5 cups of flour and I want to make 3 times the recipe. One cup is 240 milliliters. How many milliliters of flour do I need?', ...numeric(1800, 0.5, [720, 200]) },
    // F = 30 * 1.8 + 32 = 54 + 32 = 86. Wrong: 30 + 32 = 62 (the factor left out), "double it and add 30" = 90
    { text: 'What is 30 degrees Celsius in degrees Fahrenheit?', ...numeric(86, 0.01, [62, 90]) },
    // 2 h = 120 min; 150 L/min * 120 min = 18000 L; 18000 / 1000 = 18 m^3. Wrong: 0.3 (hours not turned into minutes: 150 * 2 / 1000), 1.8 (a factor of 10 lost)
    { text: 'A pump moves 150 liters per minute. How many cubic meters does it move in 2 hours? One cubic meter is 1000 liters.', ...numeric(18, 0.01, ['0.3', '1.8']) },
  ]);
}

module.exports = { units };
