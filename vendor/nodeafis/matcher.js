"use strict";
/*
 * Port of SourceAFIS engine.matcher (Java 3.18.1):
 * EdgeHashes, RootEnumerator, PairingGraph, EdgeSpider, Scoring, MatcherEngine.
 * Transparency logging is omitted (NoTransparency path), which also means
 * supportEnabled is always false, exactly like the default Java configuration.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.MatcherEngine = exports.Probe = exports.EdgeHashes = void 0;
const primitives_1 = require("./primitives");
const templates_1 = require("./templates");
const fround = Math.fround;
const COMPLEMENTARY_MAX_ANGLE_ERROR = primitives_1.FloatAngle.complementary(templates_1.Parameters.MAX_ANGLE_ERROR);
exports.EdgeHashes = {
    hash(edge) {
        const lengthBin = Math.trunc(edge.length / templates_1.Parameters.MAX_DISTANCE_ERROR);
        const referenceAngleBin = Math.trunc(fround(edge.referenceAngle / templates_1.Parameters.MAX_ANGLE_ERROR));
        const neighborAngleBin = Math.trunc(fround(edge.neighborAngle / templates_1.Parameters.MAX_ANGLE_ERROR));
        return (referenceAngleBin << 24) + (neighborAngleBin << 16) + lengthBin;
    },
    matching(probe, candidate) {
        const lengthDelta = probe.length - candidate.length;
        if (lengthDelta >= -templates_1.Parameters.MAX_DISTANCE_ERROR && lengthDelta <= templates_1.Parameters.MAX_DISTANCE_ERROR) {
            const referenceDelta = primitives_1.FloatAngle.difference(probe.referenceAngle, candidate.referenceAngle);
            if (referenceDelta <= templates_1.Parameters.MAX_ANGLE_ERROR || referenceDelta >= COMPLEMENTARY_MAX_ANGLE_ERROR) {
                const neighborDelta = primitives_1.FloatAngle.difference(probe.neighborAngle, candidate.neighborAngle);
                if (neighborDelta <= templates_1.Parameters.MAX_ANGLE_ERROR || neighborDelta >= COMPLEMENTARY_MAX_ANGLE_ERROR)
                    return true;
            }
        }
        return false;
    },
    coverage(edge) {
        const minLengthBin = Math.trunc((edge.length - templates_1.Parameters.MAX_DISTANCE_ERROR) / templates_1.Parameters.MAX_DISTANCE_ERROR);
        const maxLengthBin = Math.trunc((edge.length + templates_1.Parameters.MAX_DISTANCE_ERROR) / templates_1.Parameters.MAX_DISTANCE_ERROR);
        const angleBins = Math.ceil((2 * Math.PI) / templates_1.Parameters.MAX_ANGLE_ERROR);
        const minReferenceBin = Math.trunc(fround(primitives_1.FloatAngle.difference(edge.referenceAngle, templates_1.Parameters.MAX_ANGLE_ERROR) / templates_1.Parameters.MAX_ANGLE_ERROR));
        const maxReferenceBin = Math.trunc(fround(primitives_1.FloatAngle.add(edge.referenceAngle, templates_1.Parameters.MAX_ANGLE_ERROR) / templates_1.Parameters.MAX_ANGLE_ERROR));
        const endReferenceBin = (maxReferenceBin + 1) % angleBins;
        const minNeighborBin = Math.trunc(fround(primitives_1.FloatAngle.difference(edge.neighborAngle, templates_1.Parameters.MAX_ANGLE_ERROR) / templates_1.Parameters.MAX_ANGLE_ERROR));
        const maxNeighborBin = Math.trunc(fround(primitives_1.FloatAngle.add(edge.neighborAngle, templates_1.Parameters.MAX_ANGLE_ERROR) / templates_1.Parameters.MAX_ANGLE_ERROR));
        const endNeighborBin = (maxNeighborBin + 1) % angleBins;
        const coverage = [];
        for (let lengthBin = minLengthBin; lengthBin <= maxLengthBin; ++lengthBin)
            for (let referenceBin = minReferenceBin; referenceBin !== endReferenceBin; referenceBin = (referenceBin + 1) % angleBins)
                for (let neighborBin = minNeighborBin; neighborBin !== endNeighborBin; neighborBin = (neighborBin + 1) % angleBins)
                    coverage.push((referenceBin << 24) + (neighborBin << 16) + lengthBin);
        return coverage;
    },
    build(template) {
        const map = new Map();
        for (let reference = 0; reference < template.minutiae.length; ++reference)
            for (let neighbor = 0; neighbor < template.minutiae.length; ++neighbor)
                if (reference !== neighbor) {
                    const edge = new templates_1.IndexedEdge(template.minutiae, reference, neighbor);
                    for (const hash of exports.EdgeHashes.coverage(edge)) {
                        let list = map.get(hash);
                        if (list === undefined)
                            map.set(hash, (list = []));
                        list.push(edge);
                    }
                }
        return map;
    },
};
class Probe {
    template;
    hash;
    constructor(template, hash) {
        this.template = template;
        this.hash = hash;
    }
}
exports.Probe = Probe;
function newPair() {
    return { probe: 0, candidate: 0, probeRef: 0, candidateRef: 0, distance: 0, supportingEdges: 0 };
}
class RootList {
    count = 0;
    pairs = new Array(templates_1.Parameters.MAX_TRIED_ROOTS);
    duplicates = new Set();
    add(pair) {
        this.pairs[this.count] = pair;
        ++this.count;
    }
    discard() {
        this.count = 0;
        this.duplicates.clear();
    }
}
class PairingGraph {
    count = 0;
    tree = [null];
    byProbe = [null];
    byCandidate = [null];
    reserveProbe(probe) {
        const capacity = probe.template.minutiae.length;
        if (capacity > this.tree.length) {
            this.tree = new Array(capacity).fill(null);
            this.byProbe = new Array(capacity).fill(null);
        }
    }
    reserveCandidate(candidate) {
        const capacity = candidate.minutiae.length;
        if (this.byCandidate.length < capacity)
            this.byCandidate = new Array(capacity).fill(null);
    }
    addPair(pair) {
        this.tree[this.count] = pair;
        this.byProbe[pair.probe] = pair;
        this.byCandidate[pair.candidate] = pair;
        ++this.count;
    }
    support(pair) {
        const paired = this.byProbe[pair.probe];
        if (paired !== null && paired.candidate === pair.candidate) {
            ++paired.supportingEdges;
            ++this.byProbe[pair.probeRef].supportingEdges;
        }
    }
    clear() {
        for (let i = 0; i < this.count; ++i) {
            const pair = this.tree[i];
            this.byProbe[pair.probe] = null;
            this.byCandidate[pair.candidate] = null;
            if (i === 0)
                pair.supportingEdges = 0; // root pair is reused by RootList
            this.tree[i] = null;
        }
        this.count = 0;
    }
}
const EdgeSpider = {
    matchPairs(pstar, cstar) {
        const results = [];
        let start = 0;
        let end = 0;
        for (let cindex = 0; cindex < cstar.length; ++cindex) {
            const cedge = cstar[cindex];
            while (start < pstar.length && pstar[start].length < cedge.length - templates_1.Parameters.MAX_DISTANCE_ERROR)
                ++start;
            if (end < start)
                end = start;
            while (end < pstar.length && pstar[end].length <= cedge.length + templates_1.Parameters.MAX_DISTANCE_ERROR)
                ++end;
            for (let pindex = start; pindex < end; ++pindex) {
                const pedge = pstar[pindex];
                const rdiff = primitives_1.FloatAngle.difference(pedge.referenceAngle, cedge.referenceAngle);
                if (rdiff <= templates_1.Parameters.MAX_ANGLE_ERROR || rdiff >= COMPLEMENTARY_MAX_ANGLE_ERROR) {
                    const ndiff = primitives_1.FloatAngle.difference(pedge.neighborAngle, cedge.neighborAngle);
                    if (ndiff <= templates_1.Parameters.MAX_ANGLE_ERROR || ndiff >= COMPLEMENTARY_MAX_ANGLE_ERROR) {
                        const pair = newPair();
                        pair.probe = pedge.neighbor;
                        pair.candidate = cedge.neighbor;
                        pair.distance = cedge.length;
                        results.push(pair);
                    }
                }
            }
        }
        return results;
    },
    collectEdges(pedges, cedges, pairing, queue) {
        const reference = pairing.tree[pairing.count - 1];
        const pstar = pedges[reference.probe];
        const cstar = cedges[reference.candidate];
        for (const pair of EdgeSpider.matchPairs(pstar, cstar)) {
            pair.probeRef = reference.probe;
            pair.candidateRef = reference.candidate;
            if (pairing.byCandidate[pair.candidate] === null && pairing.byProbe[pair.probe] === null)
                queue.add(pair);
            else
                pairing.support(pair);
        }
    },
    skipPaired(pairing, queue) {
        while (!queue.isEmpty() && (pairing.byProbe[queue.peek().probe] !== null || pairing.byCandidate[queue.peek().candidate] !== null))
            pairing.support(queue.remove());
    },
    crawl(pedges, cedges, pairing, root, queue) {
        queue.add(root);
        do {
            pairing.addPair(queue.remove());
            EdgeSpider.collectEdges(pedges, cedges, pairing, queue);
            EdgeSpider.skipPaired(pairing, queue);
        } while (!queue.isEmpty());
    },
};
const RootEnumerator = {
    enumerate(probe, candidate, roots) {
        const cminutiae = candidate.minutiae;
        let lookups = 0;
        let tried = 0;
        for (const shortEdges of [false, true]) {
            for (let period = 1; period < cminutiae.length; ++period) {
                for (let phase = 0; phase <= period; ++phase) {
                    for (let creference = phase; creference < cminutiae.length; creference += period + 1) {
                        const cneighbor = (creference + period) % cminutiae.length;
                        const cedge = new templates_1.EdgeShape(cminutiae[creference], cminutiae[cneighbor]);
                        if (cedge.length >= templates_1.Parameters.MIN_ROOT_EDGE_LENGTH !== shortEdges) {
                            const matches = probe.hash.get(exports.EdgeHashes.hash(cedge));
                            if (matches !== undefined) {
                                for (const match of matches) {
                                    if (exports.EdgeHashes.matching(match, cedge)) {
                                        const duplicateKey = (match.reference << 16) | creference;
                                        if (!roots.duplicates.has(duplicateKey)) {
                                            roots.duplicates.add(duplicateKey);
                                            const pair = newPair();
                                            pair.probe = match.reference;
                                            pair.candidate = creference;
                                            roots.add(pair);
                                        }
                                        ++tried;
                                        if (tried >= templates_1.Parameters.MAX_TRIED_ROOTS)
                                            return;
                                    }
                                }
                            }
                            ++lookups;
                            if (lookups >= templates_1.Parameters.MAX_ROOT_EDGE_LOOKUPS)
                                return;
                        }
                    }
                }
            }
        }
    },
};
const Scoring = {
    compute(probe, candidate, pairing) {
        const pminutiae = probe.minutiae;
        const cminutiae = candidate.minutiae;
        const minutiaCount = pairing.count;
        const minutiaScore = templates_1.Parameters.MINUTIA_SCORE * minutiaCount;
        const minutiaFractionInProbe = pairing.count / pminutiae.length;
        const minutiaFractionInCandidate = pairing.count / cminutiae.length;
        const minutiaFraction = 0.5 * (minutiaFractionInProbe + minutiaFractionInCandidate);
        const minutiaFractionScore = templates_1.Parameters.MINUTIA_FRACTION_SCORE * minutiaFraction;
        let supportingEdgeSum = 0;
        let supportedMinutiaCount = 0;
        let minutiaTypeHits = 0;
        for (let i = 0; i < pairing.count; ++i) {
            const pair = pairing.tree[i];
            supportingEdgeSum += pair.supportingEdges;
            if (pair.supportingEdges >= templates_1.Parameters.MIN_SUPPORTING_EDGES)
                ++supportedMinutiaCount;
            if (pminutiae[pair.probe].type === cminutiae[pair.candidate].type)
                ++minutiaTypeHits;
        }
        const edgeCount = pairing.count + supportingEdgeSum;
        const edgeScore = templates_1.Parameters.EDGE_SCORE * edgeCount;
        const supportedMinutiaScore = templates_1.Parameters.SUPPORTED_MINUTIA_SCORE * supportedMinutiaCount;
        const minutiaTypeScore = templates_1.Parameters.MINUTIA_TYPE_SCORE * minutiaTypeHits;
        const innerDistanceRadius = Math.round(templates_1.Parameters.DISTANCE_ERROR_FLATNESS * templates_1.Parameters.MAX_DISTANCE_ERROR);
        const innerAngleRadius = fround(templates_1.Parameters.ANGLE_ERROR_FLATNESS * templates_1.Parameters.MAX_ANGLE_ERROR);
        let distanceErrorSum = 0;
        let angleErrorSum = 0; // Java float field — fround after every accumulation
        for (let i = 1; i < pairing.count; ++i) {
            const pair = pairing.tree[i];
            const probeEdge = new templates_1.EdgeShape(pminutiae[pair.probeRef], pminutiae[pair.probe]);
            const candidateEdge = new templates_1.EdgeShape(cminutiae[pair.candidateRef], cminutiae[pair.candidate]);
            distanceErrorSum += Math.max(innerDistanceRadius, Math.abs(probeEdge.length - candidateEdge.length));
            angleErrorSum = fround(angleErrorSum + Math.max(innerAngleRadius, primitives_1.FloatAngle.distance(probeEdge.referenceAngle, candidateEdge.referenceAngle)));
            angleErrorSum = fround(angleErrorSum + Math.max(innerAngleRadius, primitives_1.FloatAngle.distance(probeEdge.neighborAngle, candidateEdge.neighborAngle)));
        }
        const distanceErrorPotential = templates_1.Parameters.MAX_DISTANCE_ERROR * Math.max(0, pairing.count - 1);
        const distanceAccuracySum = distanceErrorPotential - distanceErrorSum;
        const distanceAccuracyScore = templates_1.Parameters.DISTANCE_ACCURACY_SCORE * (distanceErrorPotential > 0 ? distanceAccuracySum / distanceErrorPotential : 0);
        const angleErrorPotential = fround(fround(templates_1.Parameters.MAX_ANGLE_ERROR * Math.max(0, pairing.count - 1)) * 2);
        const angleAccuracySum = fround(angleErrorPotential - angleErrorSum);
        const angleAccuracyScore = templates_1.Parameters.ANGLE_ACCURACY_SCORE * (angleErrorPotential > 0 ? fround(angleAccuracySum / angleErrorPotential) : 0);
        const totalScore = minutiaScore +
            minutiaFractionScore +
            supportedMinutiaScore +
            edgeScore +
            minutiaTypeScore +
            distanceAccuracyScore +
            angleAccuracyScore;
        return Scoring.shape(totalScore);
    },
    shape(raw) {
        const P = templates_1.Parameters;
        if (raw < P.THRESHOLD_FMR_MAX)
            return 0;
        if (raw < P.THRESHOLD_FMR_2)
            return Scoring.interpolate(raw, P.THRESHOLD_FMR_MAX, P.THRESHOLD_FMR_2, 0, 3);
        if (raw < P.THRESHOLD_FMR_10)
            return Scoring.interpolate(raw, P.THRESHOLD_FMR_2, P.THRESHOLD_FMR_10, 3, 7);
        if (raw < P.THRESHOLD_FMR_100)
            return Scoring.interpolate(raw, P.THRESHOLD_FMR_10, P.THRESHOLD_FMR_100, 10, 10);
        if (raw < P.THRESHOLD_FMR_1000)
            return Scoring.interpolate(raw, P.THRESHOLD_FMR_100, P.THRESHOLD_FMR_1000, 20, 10);
        if (raw < P.THRESHOLD_FMR_10_000)
            return Scoring.interpolate(raw, P.THRESHOLD_FMR_1000, P.THRESHOLD_FMR_10_000, 30, 10);
        if (raw < P.THRESHOLD_FMR_100_000)
            return Scoring.interpolate(raw, P.THRESHOLD_FMR_10_000, P.THRESHOLD_FMR_100_000, 40, 10);
        return ((raw - P.THRESHOLD_FMR_100_000) / (P.THRESHOLD_FMR_100_000 - P.THRESHOLD_FMR_100)) * 30 + 50;
    },
    interpolate(raw, min, max, start, length) {
        return ((raw - min) / (max - min)) * length + start;
    },
};
// Java keeps this state in a ThreadLocal; Node is single-threaded per worker,
// so one module-level instance is the exact equivalent.
const thread = {
    roots: new RootList(),
    pairing: new PairingGraph(),
    queue: new primitives_1.JavaPriorityQueue((a, b) => a.distance - b.distance),
};
exports.MatcherEngine = {
    match(probe, candidate) {
        thread.pairing.reserveProbe(probe);
        thread.pairing.reserveCandidate(candidate);
        RootEnumerator.enumerate(probe, candidate, thread.roots);
        let high = 0;
        let best = -1;
        for (let i = 0; i < thread.roots.count; ++i) {
            EdgeSpider.crawl(probe.template.edges, candidate.edges, thread.pairing, thread.roots.pairs[i], thread.queue);
            const partial = Scoring.compute(probe.template, candidate, thread.pairing);
            if (best < 0 || partial > high) {
                high = partial;
                best = i;
            }
            thread.pairing.clear();
        }
        thread.roots.discard();
        return high;
    },
};
