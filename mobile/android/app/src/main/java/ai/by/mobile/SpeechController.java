package ai.by.mobile;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.webkit.WebView;

import java.util.ArrayList;

/**
 * Voice input for the Android companion (spec 25/26/32).
 *
 * The recognizer runs ONLY when the user taps MIC — there is no background
 * listening and no wake-word recording on the phone. Raw audio levels are
 * never exposed; the UI sees LISTENING / PROCESSING / result states only.
 */
public final class SpeechController {

    private SpeechController() {
    }

    public interface SpeakingChecker {
        boolean isSpeaking();
    }

    public static void listen(Activity activity, WebView webView, SpeakingChecker speakingChecker) {
        if (!SpeechRecognizer.isRecognitionAvailable(activity)) {
            inject(webView, "window.byaiVoiceError && window.byaiVoiceError('Speech recognition is not available on this phone.')");
            return;
        }
        SpeechRecognizer recognizer = SpeechRecognizer.createSpeechRecognizer(activity);
        recognizer.setRecognitionListener(new RecognitionListener() {
            @Override
            public void onReadyForSpeech(Bundle params) {
                inject(webView, "window.byaiVoiceState && window.byaiVoiceState('LISTENING')");
            }

            @Override
            public void onBeginningOfSpeech() {
            }

            @Override
            public void onRmsChanged(float rmsdB) {
                // Intentionally unused: raw audio levels stay on this side of the bridge.
            }

            @Override
            public void onBufferReceived(byte[] buffer) {
            }

            @Override
            public void onEndOfSpeech() {
                inject(webView, "window.byaiVoiceState && window.byaiVoiceState('PROCESSING')");
            }

            @Override
            public void onError(int error) {
                String human;
                switch (error) {
                    case SpeechRecognizer.ERROR_NO_MATCH:
                    case SpeechRecognizer.ERROR_SPEECH_TIMEOUT:
                        human = "I couldn't hear that. Try again.";
                        break;
                    case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS:
                        human = "Microphone access is required for voice input.";
                        break;
                    default:
                        human = "Voice input failed. Try again.";
                        break;
                }
                inject(webView, "window.byaiVoiceError && window.byaiVoiceError(" + jsString(human) + ")");
                recognizer.destroy();
            }

            @Override
            public void onResults(Bundle results) {
                ArrayList<String> list = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                String text = list != null && !list.isEmpty() ? list.get(0) : "";
                if (!text.isEmpty()) {
                    inject(webView, "window.byaiVoiceResult && window.byaiVoiceResult(" + jsString(text) + ")");
                } else {
                    inject(webView, "window.byaiVoiceError && window.byaiVoiceError('I couldn\\'t hear that. Try again.')");
                }
                recognizer.destroy();
            }

            @Override
            public void onPartialResults(Bundle partialResults) {
            }

            @Override
            public void onEvent(int eventType, Bundle params) {
            }
        });

        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false);
        recognizer.startListening(intent);
    }

    private static void inject(WebView webView, String js) {
        webView.post(() -> {
            try {
                webView.evaluateJavascript(js, null);
            } catch (Exception ignored) {
                // the page may have navigated; never crash over a callback
            }
        });
    }

    private static String jsString(String value) {
        return "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"") + "\"";
    }
}
