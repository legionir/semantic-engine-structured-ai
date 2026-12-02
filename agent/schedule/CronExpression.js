"use strict";

/*
|--------------------------------------------------------------------------
| Cron expressions (roadmap P5-07)
|--------------------------------------------------------------------------
|
| The standard five fields, read in an IANA time zone:
|
|   minute hour day-of-month month day-of-week
|   0,30   9-17 *            *     mon-fri   (every half hour, workdays)
|
| Each field takes *, a number, a range a-b, a step (star)/n or a-b/n, and
| comma lists of those. Months and weekdays also take names (jan, mon);
| 7 is Sunday like 0. @hourly, @daily (@midnight), @weekly, @monthly and
| @yearly (@annually) are shorthands. As in cron, when both day fields are
| restricted a day matches either of them.
|
| next(expression, after, timeZone) is the first matching minute strictly
| after `after`. It walks forward by minutes, skipping whole hours and
| days that cannot match, so a yearly job is found in a few hundred steps.
*/

const FIELDS = Object.freeze([
    { name: "minute", min: 0, max: 59 },
    { name: "hour", min: 0, max: 23 },
    { name: "day of month", min: 1, max: 31 },
    { name: "month", min: 1, max: 12, names: ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"] },
    { name: "day of week", min: 0, max: 7, names: ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] }
]);

const MACROS = Object.freeze({
    "@yearly": "0 0 1 1 *",
    "@annually": "0 0 1 1 *",
    "@monthly": "0 0 1 * *",
    "@weekly": "0 0 * * 0",
    "@daily": "0 0 * * *",
    "@midnight": "0 0 * * *",
    "@hourly": "0 * * * *"
});

const SEARCH = Object.freeze({ years: 5, minute: 60000 });
const WEEKDAYS = Object.freeze({ Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 });


function invalid(message) {

    return Object.assign(new Error(`invalid cron expression: ${message}`), { status: 400 });
}


function valueOf(text, field) {

    const lower = text.toLowerCase();
    const named = field.names ? field.names.indexOf(lower) : -1;

    if (named !== -1) return named + (field.min === 1 ? 1 : 0);
    if (!/^\d+$/.test(text)) throw invalid(`"${text}" is not a ${field.name}`);

    const value = Number(text);

    if (value < field.min || value > field.max) throw invalid(`${field.name} ${value} is outside ${field.min}-${field.max}`);

    return value;
}


function parseField(text, field) {

    const values = new Set();

    for (const part of text.split(",")) {

        const [range, stepText, extra] = part.split("/");

        if (extra !== undefined || range === "") throw invalid(`"${part}" in the ${field.name} field`);

        const step = stepText === undefined ? 1 : Number(stepText);

        if (!Number.isInteger(step) || step < 1) throw invalid(`step "${stepText}" in the ${field.name} field`);

        let low = field.min;
        let high = field.max;

        if (range !== "*") {
            const [from, to] = range.split("-");
            low = valueOf(from, field);
            high = to === undefined ? (stepText === undefined ? low : field.max) : valueOf(to, field);
        }

        if (low > high) throw invalid(`range ${range} runs backwards`);

        for (let value = low; value <= high; value += step) values.add(value);
    }

    /* Sunday is 0 and 7 */
    if (field.name === "day of week" && values.has(7)) {
        values.delete(7);
        values.add(0);
    }

    return { values, any: text === "*" };
}


function parse(expression) {

    const source = String(expression || "").trim().toLowerCase();
    const text = MACROS[source] || source;
    const parts = text.split(/\s+/);

    if (parts.length !== 5) throw invalid(`"${expression}" needs 5 fields (minute hour day month weekday)`);

    const [minute, hour, day, month, weekday] = parts.map((part, index) => parseField(part, FIELDS[index]));

    return { minute, hour, day, month, weekday, source: text };
}


/* the wall-clock fields of an instant in a time zone */
function localFields(ms, formatter) {

    const parts = Object.fromEntries(formatter.formatToParts(new Date(ms)).map(part => [part.type, part.value]));

    return {
        minute: Number(parts.minute),
        hour: Number(parts.hour) % 24,
        day: Number(parts.day),
        month: Number(parts.month),
        weekday: WEEKDAYS[parts.weekday]
    };
}


function formatterFor(timeZone) {

    try {
        return new Intl.DateTimeFormat("en-US", {
            timeZone: timeZone || "UTC",
            hourCycle: "h23",
            year: "numeric", month: "numeric", day: "numeric",
            hour: "numeric", minute: "numeric", weekday: "short"
        });
    } catch {
        throw Object.assign(new Error(`unknown time zone "${timeZone}"`), { status: 400 });
    }
}


function dayMatches(cron, local) {

    const byDay = cron.day.values.has(local.day);
    const byWeekday = cron.weekday.values.has(local.weekday);

    if (cron.day.any || cron.weekday.any) return byDay && byWeekday;

    return byDay || byWeekday;
}


/* the first matching minute strictly after `after` (ms), or null */
function next(expression, after = Date.now(), timeZone = "UTC") {

    const cron = typeof expression === "string" ? parse(expression) : expression;
    const formatter = formatterFor(timeZone);
    const limit = after + SEARCH.years * 366 * 24 * 60 * SEARCH.minute;

    let at = Math.floor(after / SEARCH.minute) * SEARCH.minute + SEARCH.minute;

    while (at <= limit) {

        const local = localFields(at, formatter);

        /* a month that cannot match is crossed in whole days, up to its 27th */
        if (!cron.month.values.has(local.month) && local.day < 27) {
            at += (27 - local.day) * 24 * 60 * SEARCH.minute;
            continue;
        }

        if (!cron.month.values.has(local.month) || !dayMatches(cron, local)) {
            /* to the next local day; an hour short, so a 23-hour day is never jumped */
            at += Math.max(1, (23 - local.hour) * 60 - local.minute) * SEARCH.minute;
            continue;
        }

        if (!cron.hour.values.has(local.hour)) {
            at += (60 - local.minute) * SEARCH.minute;
            continue;
        }

        if (cron.minute.values.has(local.minute)) return at;

        at += SEARCH.minute;
    }

    return null;
}


/* a valid expression and zone, or a 400 error that says what is wrong */
function validate(expression, timeZone) {

    const cron = parse(expression);
    formatterFor(timeZone);

    if (next(cron, Date.now(), timeZone) === null) throw invalid(`"${expression}" never matches`);

    return cron.source;
}


module.exports = { parse, next, validate };
