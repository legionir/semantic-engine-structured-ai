/*
|--------------------------------------------------------------------------
| Cron in words (W4-7 / B1)
|--------------------------------------------------------------------------
|
| The Schedules panel shows a job's cron as a sentence ("Weekdays at
| 09:00") beside the raw expression, and the New job form says what is
| wrong with a cron as it is typed — the same grammar the server reads
| (agent/schedule/CronExpression.js): five fields of *, numbers, ranges,
| steps and comma lists, month and weekday names, and the @ shorthands.
| The server still has the last word: its 400 lands under the field too.
|--------------------------------------------------------------------------
*/

const FIELDS = Object.freeze([
    { name: "minute", min: 0, max: 59 },
    { name: "hour", min: 0, max: 23 },
    { name: "day", min: 1, max: 31 },
    { name: "month", min: 1, max: 12, names: ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"] },
    { name: "weekday", min: 0, max: 7, names: ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] }
]);

const MACROS = Object.freeze({
    "@yearly": "0 0 1 1 *", "@annually": "0 0 1 1 *", "@monthly": "0 0 1 * *", "@weekly": "0 0 * * 0",
    "@daily": "0 0 * * *", "@midnight": "0 0 * * *", "@hourly": "0 * * * *"
});

const DAY_NAMES = Object.freeze(["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]);
const MONTH_NAMES = Object.freeze(["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]);


function valueOf(text, field) {

    const named = field.names ? field.names.indexOf(text) : -1;

    if (named !== -1) return named + field.min;
    if (!/^\d+$/.test(text)) throw new Error(`"${text}" is not a ${field.name}`);

    const value = Number(text);

    if (value < field.min || value > field.max) throw new Error(`${field.name} ${value} is outside ${field.min}-${field.max}`);

    return value;
}


function checkField(text, field) {

    for (const part of text.split(",")) {

        const [range, step, extra] = part.split("/");

        if (extra !== undefined || range === "") throw new Error(`"${part}" in the ${field.name} field`);
        if (step !== undefined && !(/^\d+$/.test(step) && Number(step) >= 1)) throw new Error(`step "${step}" in the ${field.name} field`);
        if (range === "*") continue;

        const [from, to] = range.split("-");
        const low = valueOf(from, field);

        if (to !== undefined && low > valueOf(to, field)) throw new Error(`range ${range} runs backwards`);
    }
}


/* the five fields of a cron, or null when it is not one */
function fieldsOf(expression) {

    const source = String(expression || "").trim().toLowerCase();
    const parts = (MACROS[source] || source).split(/\s+/);

    return parts.length === 5 ? parts : null;
}


/* what is wrong with a cron, in words; null when the server will take it */
export function cronProblem(expression) {

    if (!String(expression || "").trim()) return "Enter a cron: minute hour day month weekday.";

    const parts = fieldsOf(expression);

    if (!parts) return "A cron has 5 fields: minute hour day month weekday (or @hourly, @daily…).";

    try {
        parts.forEach((part, index) => checkField(part, FIELDS[index]));
    } catch (error) {
        return `Invalid cron: ${error.message}.`;
    }

    return null;
}


const pad = value => String(value).padStart(2, "0");
const plain = text => /^\d+$/.test(text);

function dayList(text) {

    if (text === "1-5" || text === "mon-fri") return "Weekdays";
    if (text === "0,6" || text === "6,0" || text === "sat,sun" || text === "sun,sat") return "Weekends";

    const days = text.split(",").map(part => {
        const index = FIELDS[4].names.indexOf(part);
        const value = index !== -1 ? index : plain(part) ? Number(part) % 7 : null;
        return value === null ? null : DAY_NAMES[value];
    });

    return days.includes(null) ? null : `Every ${days.join(", ")}`;
}


/* a cron as a sentence ("Weekdays at 09:00"); null when it has no plain reading */
export function cronText(expression) {

    if (cronProblem(expression)) return null;

    const [minute, hour, day, month, weekday] = fieldsOf(expression);
    const anyDate = day === "*" && month === "*";

    if (minute === "*" && hour === "*" && anyDate && weekday === "*") return "Every minute";

    const everyMinutes = /^\*\/(\d+)$/.exec(minute);
    if (everyMinutes && hour === "*" && anyDate && weekday === "*") return `Every ${everyMinutes[1]} minutes`;

    if (!plain(minute)) return null;
    if (hour === "*" && anyDate && weekday === "*") return Number(minute) === 0 ? "Every hour" : `Every hour at :${pad(minute)}`;

    const everyHours = /^\*\/(\d+)$/.exec(hour);
    if (everyHours && anyDate && weekday === "*") return `Every ${everyHours[1]} hours at :${pad(minute)}`;

    if (!plain(hour)) return null;

    const at = `at ${pad(hour)}:${pad(minute)}`;

    if (anyDate && weekday === "*") return `Every day ${at}`;

    if (anyDate) {
        const days = dayList(weekday);
        return days ? `${days} ${at}` : null;
    }

    if (plain(day) && month === "*" && weekday === "*") return `Monthly on day ${Number(day)} ${at}`;

    if (plain(day) && weekday === "*" && (plain(month) || FIELDS[3].names.includes(month))) {
        const index = plain(month) ? Number(month) - 1 : FIELDS[3].names.indexOf(month);
        return `Every year on ${Number(day)} ${MONTH_NAMES[index]} ${at}`;
    }

    return null;
}
