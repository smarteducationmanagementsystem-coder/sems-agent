"use strict";
/*
 * nodeAFIS — pure-TypeScript port of the SourceAFIS 3.18.1 fingerprint matcher.
 * Java reference implementation: https://github.com/robertvazan/sourceafis-java (Apache-2.0).
 * Phase 1 scope: template deserialization (.tpl CBOR) + 1:N matching.
 * Extraction (image → template) is not ported yet — use the Java sidecar or fjfx for enrollment.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.FingerprintMatcher = exports.FingerprintTemplate = exports.FingerprintImage = void 0;
const extractor_1 = require("./extractor");
const image_1 = require("./image");
Object.defineProperty(exports, "FingerprintImage", { enumerable: true, get: function () { return image_1.FingerprintImage; } });
const matcher_1 = require("./matcher");
const templates_1 = require("./templates");
class FingerprintTemplate {
    /** @internal */
    inner;
    /** Deserializes a CBOR template produced by SourceAFIS `FingerprintTemplate.toByteArray()`. */
    constructor(serialized) {
        if (!(serialized instanceof Uint8Array))
            throw new TypeError('serialized template must be a Uint8Array/Buffer');
        this.inner = templates_1.SearchTemplate.fromByteArray(serialized);
    }
    static wrap(inner) {
        return Object.create(FingerprintTemplate.prototype, { inner: { value: inner } });
    }
    /** Extracts a template from a fingerprint image (Java `new FingerprintTemplate(FingerprintImage)`). */
    static fromImage(image) {
        const features = (0, extractor_1.extractFeatures)(image.matrix, image.dpi);
        return FingerprintTemplate.wrap(new templates_1.SearchTemplate(features.width, features.height, features.minutiae));
    }
    static empty() {
        return FingerprintTemplate.wrap(templates_1.SearchTemplate.EMPTY);
    }
    /** Serializes back to SourceAFIS-compatible CBOR (readable by the Java 3.18.x implementation). */
    toByteArray() {
        return this.inner.toByteArray();
    }
}
exports.FingerprintTemplate = FingerprintTemplate;
class FingerprintMatcher {
    probe;
    constructor(probe) {
        if (!probe)
            throw new TypeError('probe is required');
        this.probe = new matcher_1.Probe(probe.inner, matcher_1.EdgeHashes.build(probe.inner));
    }
    /**
     * Similarity score, identical to SourceAFIS Java. Threshold 40 ≈ FMR 0.01%.
     * Thread-note: safe to call repeatedly for 1:N; single-threaded per Node worker.
     */
    match(candidate) {
        if (!candidate)
            throw new TypeError('candidate is required');
        return matcher_1.MatcherEngine.match(this.probe, candidate.inner);
    }
}
exports.FingerprintMatcher = FingerprintMatcher;
