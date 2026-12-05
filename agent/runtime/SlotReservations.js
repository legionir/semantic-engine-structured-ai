"use strict";

/*
|--------------------------------------------------------------------------|
| Scheduler slot reservations
|--------------------------------------------------------------------------|
|
| admit() must grant exactly what the later schedule() will do, so the
| decision and the execution are joined by a ticket:
|
|   kind "start"  a slot in the inflight capacity, counted by canStart
|                 until the matching schedule() consumes it
|   kind "queue"  a place in the queue depth, so a burst of admits is not
|                 all told "queued" and then rejected by schedule()
|
| A ticket whose schedule() never arrives (startTask failed in between)
| expires after TTL_MS, so no slot leaks.
|
| One claim per key: consumed only by the schedule() that carries the
| ticket — a neighbouring call can never steal it.
|--------------------------------------------------------------------------|
*/

class SlotReservations {

    /* an admission is consumed within milliseconds of being granted; half
       a minute is a safety net against a leaked slot, not a tuning knob */
    static TTL_MS = 30_000;


    constructor() {
        this.byKey = new Map();
        this.seq = 0;
    }


    live(key) {

        const list = this.byKey.get(key);

        if (!list) {
            return [];
        }

        const now = Date.now();
        const fresh = list.filter(item => now - item.at < SlotReservations.TTL_MS);

        if (fresh.length > 0) {
            this.byKey.set(key, fresh);
        } else {
            this.byKey.delete(key);
        }

        return fresh;
    }


    count(key, kind) {

        return this.live(key).filter(item => item.kind === kind).length;
    }


    totalCount(kind) {

        let total = 0;

        for (const key of [...this.byKey.keys()]) {
            total += this.count(key, kind);
        }

        return total;
    }


    hold(key, kind) {

        const ticket = `res-${++this.seq}`;
        const list = this.byKey.get(key) || [];
        list.push({ id: ticket, at: Date.now(), kind });
        this.byKey.set(key, list);

        return ticket;
    }


    consume(key, ticket) {

        if (!ticket) {
            return null;
        }

        const live = this.live(key);
        const index = live.findIndex(item => item.id === ticket);

        if (index === -1) {
            return null;
        }

        const [claim] = live.splice(index, 1);

        if (live.length > 0) {
            this.byKey.set(key, live);
        } else {
            this.byKey.delete(key);
        }

        return claim;
    }


    clear() {
        this.byKey.clear();
    }
}


module.exports = { SlotReservations };
