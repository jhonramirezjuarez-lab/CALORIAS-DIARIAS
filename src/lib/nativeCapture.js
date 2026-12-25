import { App } from '@capacitor/app';
import { Camera } from '@capacitor/camera';
import { Capacitor } from '@capacitor/core';
import { BarcodeScanner } from '@capacitor-mlkit/barcode-scanning';

let restoredCallback = null;
let appListenerInitialized = false;

export function registerAppRestoreHandler(onRestored) {
  restoredCallback = onRestored;
  if (appListenerInitialized || !Capacitor.isNativePlatform()) return;
  appListenerInitialized = true;

  App.addListener('appRestoredResult', async (event) => {
    if (!restoredCallback || !event.success) return;
    if (event.pluginId === 'Camera' && event.data?.webPath) {
      const compressed = await compressImageFromUrl(event.data.webPath);
      restoredCallback({ type: 'photo', blob: compressed });
    } else if (event.pluginId === 'BarcodeScanner' && event.data?.barcodes?.[0]?.rawValue) {
      restoredCallback({ type: 'barcode', code: event.data.barcodes[0].rawValue });
    }
  });
}

export async function compressImageBlob(blob, maxSide = 1024, quality = 0.78) {
  const url = URL.createObjectURL(blob);
  try {
    return await compressImageFromUrl(url, maxSide, quality);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function compressImageFromUrl(url, maxSide = 1024, quality = 0.78) {
  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('No se pudo leer la imagen seleccionada.'));
    el.src = url;
  });

  const scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
  const width = Math.max(1, Math.round((img.width || 800) * scale));
  const height = Math.max(1, Math.round((img.height || 600) * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, width, height);

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (result) => {
        if (result) resolve(result);
        else reject(new Error('No se pudo comprimir la foto.'));
      },
      'image/jpeg',
      quality
    );
  });
}

function pickImageViaFileInput() {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.capture = 'environment';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) {
        reject(new Error('cancelled'));
        return;
      }
      try {
        resolve(await compressImageBlob(file));
      } catch (err) {
        reject(err);
      }
    };
    input.click();
  });
}

/**
 * Captura foto con @capacitor/camera@9 (takePhoto) o fallback <input type="file"> en web
 * y comprime en el dispositivo antes de enviarla a Capa 1.
 */
export async function captureCompressedFoodPhoto() {
  if (!Capacitor.isNativePlatform()) {
    return pickImageViaFileInput();
  }

  const result = await Camera.takePhoto({
    quality: 85,
    targetWidth: 1280,
    targetHeight: 1280,
    correctOrientation: true,
  });

  const webPath = result?.webPath || (result?.base64String ? `data:image/jpeg;base64,${result.base64String}` : null);
  if (!webPath) {
    throw new Error('No se recibió ninguna fotografía.');
  }
  return compressImageFromUrl(webPath);
}

/**
 * Escaneo en WebView Android usando @capacitor-mlkit/barcode-scanning@9:
 * 1) Intenta `scan()` (interfaz nativa Google ML Kit sin modificar transparencia del WebView).
 * 2) Si falta el módulo de Play Services, ofrece/usa `startScan()` detrás del WebView
 *    aplicando `.barcode-scanner-active` para transparentar la UI excepto el overlay.
 */
export async function scanProductBarcode({ onOverlayChange, onCancelRef } = {}) {
  if (!Capacitor.isNativePlatform()) {
    return {
      mode: 'manual_fallback',
      reason: 'En navegador web sin WebView nativo, escribe el código de barras o usa una foto.',
    };
  }

  try {
    const { available } = await BarcodeScanner.isGoogleBarcodeScannerModuleAvailable();
    if (available) {
      const { barcodes } = await BarcodeScanner.scan({ autoZoom: true });
      const raw = barcodes?.[0]?.rawValue;
      return raw ? { mode: 'native', code: raw } : { mode: 'cancelled' };
    }
    // Dispara descarga en segundo plano para futuros escaneos
    BarcodeScanner.installGoogleBarcodeScannerModule().catch(() => {});
  } catch {
    // Continuar al respaldo integrado startScan() sobre WebView transparente
  }

  const perms = await BarcodeScanner.requestPermissions();
  if (perms.camera !== 'granted') {
    throw new Error('Se requiere permiso de cámara para escanear códigos de barras.');
  }

  return new Promise(async (resolve, reject) => {
    let settled = false;
    const cleanup = async () => {
      document.documentElement.classList.remove('barcode-scanner-active');
      document.body.classList.remove('barcode-scanner-active');
      onOverlayChange?.(false);
      await BarcodeScanner.removeAllListeners().catch(() => {});
      await BarcodeScanner.stopScan().catch(() => {});
    };

    if (onCancelRef) {
      onCancelRef(async () => {
        if (settled) return;
        settled = true;
        await cleanup();
        resolve({ mode: 'cancelled' });
      });
    }

    try {
      document.documentElement.classList.add('barcode-scanner-active');
      document.body.classList.add('barcode-scanner-active');
      onOverlayChange?.(true);

      const listener = await BarcodeScanner.addListener('barcodesScanned', async (event) => {
        const raw = event?.barcodes?.[0]?.rawValue;
        if (!raw || settled) return;
        settled = true;
        await listener.remove().catch(() => {});
        await cleanup();
        resolve({ mode: 'webview_startScan', code: raw });
      });

      await BarcodeScanner.startScan();
    } catch (err) {
      if (!settled) {
        settled = true;
        await cleanup();
        reject(err);
      }
    }
  });
}

export async function toggleScannerTorch() {
  if (!Capacitor.isNativePlatform()) return false;
  try {
    const { available } = await BarcodeScanner.isTorchAvailable();
    if (!available) return false;
    await BarcodeScanner.toggleTorch();
    const { enabled } = await BarcodeScanner.isTorchEnabled();
    return enabled;
  } catch {
    return false;
  }
}

export function startVoiceDictationMX({ onTranscript, onError, onEnd }) {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    onError?.('El dictado por voz no está disponible en este navegador; escribe tu comida directamente.');
    return null;
  }
  const recognition = new SpeechRecognition();
  recognition.lang = 'es-MX';
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;

  recognition.onresult = (event) => {
    const transcript = event.results?.[0]?.[0]?.transcript || '';
    if (transcript) onTranscript?.(transcript);
  };
  recognition.onerror = (event) => {
    onError?.(`Error de micrófono: ${event.error}`);
  };
  recognition.onend = () => onEnd?.();
  recognition.start();
  return recognition;
}
