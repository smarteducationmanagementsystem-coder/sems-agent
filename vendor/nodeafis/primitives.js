"use strict";
/*
 * Port of SourceAFIS engine.primitives (Java 3.18.1), matcher subset.
 * Java `float` arithmetic is emulated with Math.fround after every operation —
 * fround(double op) is exactly the correctly-rounded binary32 result for +,-,*,/
 * on binary32 operands, so scores stay bit-identical to the Java implementation.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.JavaPriorityQueue = exports.DoubleAngle = exports.FloatAngle = void 0;
exports.atanVector = atanVector;
exports.interpolate = interpolate;
exports.interpolate2d = interpolate2d;
exports.interpolateExponential = interpolateExponential;
const fround = Math.fround;
exports.FloatAngle = {
    PI2: fround(2 * Math.PI),
    PI: fround(Math.PI),
    HALF_PI: fround(0.5 * Math.PI),
    add(start, delta) {
        const angle = fround(start + delta);
        return angle < exports.FloatAngle.PI2 ? angle : fround(angle - exports.FloatAngle.PI2);
    },
    difference(first, second) {
        const angle = fround(first - second);
        return angle >= 0 ? angle : fround(angle + exports.FloatAngle.PI2);
    },
    distance(first, second) {
        const delta = Math.abs(fround(first - second));
        return delta <= exports.FloatAngle.PI ? delta : fround(exports.FloatAngle.PI2 - delta);
    },
    opposite(angle) {
        return angle < exports.FloatAngle.PI ? fround(angle + exports.FloatAngle.PI) : fround(angle - exports.FloatAngle.PI);
    },
    complementary(angle) {
        const complement = fround(exports.FloatAngle.PI2 - angle);
        return complement < exports.FloatAngle.PI2 ? complement : fround(complement - exports.FloatAngle.PI2);
    },
    normalized(angle) {
        return angle >= 0 && angle < exports.FloatAngle.PI2;
    },
};
/** DoubleAngle.atan(DoublePoint) — double precision, no rounding games. */
function atanVector(x, y) {
    const angle = Math.atan2(y, x);
    return angle >= 0 ? angle : angle + 2 * Math.PI;
}
/** Port of engine.primitives.DoubleAngle (double-precision subset used by the extractor). */
exports.DoubleAngle = {
    PI2: 2 * Math.PI,
    atan: atanVector,
    toOrientation(angle) {
        return angle < Math.PI ? 2 * angle : 2 * (angle - Math.PI);
    },
    fromOrientation(angle) {
        return 0.5 * angle;
    },
    add(start, delta) {
        const angle = start + delta;
        return angle < exports.DoubleAngle.PI2 ? angle : angle - exports.DoubleAngle.PI2;
    },
    bucketCenter(bucket, resolution) {
        return (exports.DoubleAngle.PI2 * (2 * bucket + 1)) / (2 * resolution);
    },
    quantize(angle, resolution) {
        const result = Math.trunc(angle * (1 / exports.DoubleAngle.PI2) * resolution);
        if (result < 0)
            return 0;
        if (result >= resolution)
            return resolution - 1;
        return result;
    },
    opposite(angle) {
        return angle < Math.PI ? angle + Math.PI : angle - Math.PI;
    },
    distance(first, second) {
        const delta = Math.abs(first - second);
        return delta <= Math.PI ? delta : exports.DoubleAngle.PI2 - delta;
    },
};
function interpolate(start, end, position) {
    return start + position * (end - start);
}
function interpolate2d(bottomleft, bottomright, topleft, topright, x, y) {
    const left = interpolate(topleft, bottomleft, y);
    const right = interpolate(topright, bottomright, y);
    return interpolate(left, right, x);
}
function interpolateExponential(start, end, position) {
    return Math.pow(end / start, position) * start;
}
/**
 * Replica of java.util.PriorityQueue (binary heap, identical siftUp/siftDown),
 * so that ties in the comparator pop in exactly the same order as in Java.
 */
class JavaPriorityQueue {
    compare;
    heap = [];
    count = 0;
    constructor(compare) {
        this.compare = compare;
    }
    get size() {
        return this.count;
    }
    isEmpty() {
        return this.count === 0;
    }
    peek() {
        return this.heap[0];
    }
    add(item) {
        if (this.count === 0)
            this.heap[0] = item;
        else
            this.siftUp(this.count, item);
        this.count++;
    }
    remove() {
        const result = this.heap[0];
        const last = this.heap[--this.count];
        this.heap.length = this.count;
        if (this.count !== 0)
            this.siftDown(0, last);
        return result;
    }
    siftUp(index, item) {
        while (index > 0) {
            const parent = (index - 1) >>> 1;
            if (this.compare(item, this.heap[parent]) >= 0)
                break;
            this.heap[index] = this.heap[parent];
            index = parent;
        }
        this.heap[index] = item;
    }
    siftDown(index, item) {
        const half = this.count >>> 1;
        while (index < half) {
            let child = 2 * index + 1;
            const right = child + 1;
            if (right < this.count && this.compare(this.heap[child], this.heap[right]) > 0)
                child = right;
            if (this.compare(item, this.heap[child]) <= 0)
                break;
            this.heap[index] = this.heap[child];
            index = child;
        }
        this.heap[index] = item;
    }
}
exports.JavaPriorityQueue = JavaPriorityQueue;
