import * as faceapi from '@vladmandic/face-api';
import type { DetectedFaceBox } from '../types';

export const SAMPLES_REQUIRED = 5;
export const BLINK_WINDOW_MS = 4000;
export const SIMILARITY_THRESHOLD = 0.72;
export const RETENTION_DAYS = 90;
export const MIN_FACE_WIDTH_RATIO = 0.15;

const TINY_DETECTOR_OPTIONS = new faceapi.TinyFaceDetectorOptions({
  inputSize: 224,
  scoreThreshold: 0.45,
});

export interface FaceLandmarksResult {
  box: DetectedFaceBox;
  leftEar: number;
  rightEar: number;
}

export interface FaceDetectionResult extends FaceLandmarksResult {
  descriptor: number[];
}

let modelsLoaded = false;
let loadingPromise: Promise<void> | null = null;

export async function loadFaceModels(): Promise<void> {
  if (modelsLoaded) return;
  if (loadingPromise) return loadingPromise;

  loadingPromise = (async () => {
    const modelUrl = '/models';
    await Promise.all([
      faceapi.nets.tinyFaceDetector.loadFromUri(modelUrl),
      faceapi.nets.faceLandmark68TinyNet.loadFromUri(modelUrl),
      faceapi.nets.faceRecognitionNet.loadFromUri(modelUrl),
    ]);
    modelsLoaded = true;
  })().catch((err) => {
    loadingPromise = null;
    throw err;
  });

  return loadingPromise;
}

function dist(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function eyeAspectRatio(eye: faceapi.Point[]): number {
  if (eye.length < 6) return 0.3;
  const v1 = dist(eye[1], eye[5]);
  const v2 = dist(eye[2], eye[4]);
  const h = dist(eye[0], eye[3]);
  if (h <= 1e-6) return 0.3;
  return (v1 + v2) / (2.0 * h);
}

export function vectorNorm(vec: number[]): number {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    sumSq += vec[i] * vec[i];
  }
  return Math.sqrt(sumSq);
}

export function averageDescriptors(samples: number[][]): number[] {
  if (samples.length === 0) return [];
  const dim = samples[0].length;
  const avg = new Array<number>(dim).fill(0);
  for (const s of samples) {
    for (let i = 0; i < dim; i++) {
      avg[i] += (s[i] ?? 0) / samples.length;
    }
  }
  return avg;
}

/**
 * Computes calibrated face similarity (0.00 - 1.00) from Euclidean distance
 * on 128-d FaceRecognitionNet descriptors.
 * Same person (distance ~0.28-0.44) -> ~0.84-0.93
 * Different person (distance ~0.62-0.90) -> ~0.31-0.67
 */
export function faceSimilarity(liveRaw: number[], stored: number[]): number {
  if (liveRaw.length === 0 || liveRaw.length !== stored.length) return -1;

  const liveNorm = vectorNorm(liveRaw);
  const storedNorm = vectorNorm(stored);
  if (liveNorm <= 1e-6 || storedNorm <= 1e-6) return -1;

  const scaleStored =
    Math.abs(storedNorm - 1.0) < 0.03 && liveNorm < 0.92 ? liveNorm : 1.0;

  let distSq = 0;
  for (let i = 0; i < liveRaw.length; i++) {
    const diff = liveRaw[i] - stored[i] * scaleStored;
    distSq += diff * diff;
  }

  return Math.max(0, 1 - 0.85 * distSq);
}

export async function detectLandmarksFromMedia(
  media: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement
): Promise<FaceLandmarksResult[]> {
  await loadFaceModels();
  const detections = await faceapi
    .detectAllFaces(media, TINY_DETECTOR_OPTIONS)
    .withFaceLandmarks(true);

  return detections.map((d) => {
    const leftEar = eyeAspectRatio(d.landmarks.getLeftEye());
    const rightEar = eyeAspectRatio(d.landmarks.getRightEye());
    return {
      box: {
        x: d.detection.box.x,
        y: d.detection.box.y,
        width: d.detection.box.width,
        height: d.detection.box.height,
        ear: (leftEar + rightEar) / 2,
      },
      leftEar,
      rightEar,
    };
  });
}

export async function detectFacesFromMedia(
  media: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement
): Promise<FaceDetectionResult[]> {
  await loadFaceModels();
  const detections = await faceapi
    .detectAllFaces(media, TINY_DETECTOR_OPTIONS)
    .withFaceLandmarks(true)
    .withFaceDescriptors();

  return detections.map((d) => {
    const leftEar = eyeAspectRatio(d.landmarks.getLeftEye());
    const rightEar = eyeAspectRatio(d.landmarks.getRightEye());
    return {
      box: {
        x: d.detection.box.x,
        y: d.detection.box.y,
        width: d.detection.box.width,
        height: d.detection.box.height,
        ear: (leftEar + rightEar) / 2,
      },
      descriptor: Array.from(d.descriptor),
      leftEar,
      rightEar,
    };
  });
}

export function captureCompressedPhoto(
  media: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  mirror = false,
  maxSize = 160,
  quality = 0.55
): string | undefined {
  const srcW =
    media instanceof HTMLVideoElement
      ? media.videoWidth
      : media instanceof HTMLImageElement
        ? media.naturalWidth || media.width
        : media.width;
  const srcH =
    media instanceof HTMLVideoElement
      ? media.videoHeight
      : media instanceof HTMLImageElement
        ? media.naturalHeight || media.height
        : media.height;

  if (!srcW || !srcH) return undefined;

  const scale = Math.min(1, maxSize / Math.max(srcW, srcH));
  const w = Math.max(1, Math.round(srcW * scale));
  const h = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return undefined;

  if (mirror) {
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(media, 0, 0, w, h);

  let dataUrl = canvas.toDataURL('image/jpeg', quality);
  if (dataUrl.length > 14_000) {
    dataUrl = canvas.toDataURL('image/jpeg', 0.4);
  }
  return dataUrl;
}

