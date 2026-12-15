package pl.eksiegowyai.twa;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.widget.Toast;

import androidx.browser.customtabs.CustomTabsIntent;

import com.android.billingclient.api.BillingClient;
import com.android.billingclient.api.BillingClientStateListener;
import com.android.billingclient.api.BillingResult;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;

/**
 * Alternative billing only (EEA) bridge between the web app and Stripe.
 *
 * Opened by the web app with {@code eksiegowyai://alt-billing?nonce=...}. For every purchase it
 * runs Google's required sequence: connect with enableAlternativeBillingOnly, check
 * availability, show Google's information dialog, create the external transaction token. The
 * token and the single-use nonce go to our backend, which answers with a Stripe Checkout URL that
 * is opened in a Custom Tab. The backend reports the transaction to Google.
 *
 * The nonce, not the user's session, authorizes the backend call: it is single use and expires
 * after 10 minutes. Never log the nonce or the token.
 */
public class AltBillingActivity extends Activity {
    private static final String TAG = "AltBilling";
    private static final Pattern NONCE = Pattern.compile("^[0-9a-f]{64}$");
    private static final String CHECKOUT_HOST = "checkout.stripe.com";
    private static final int TIMEOUT_MS = 15000;

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private BillingClient billingClient;
    private String nonce;
    private boolean flowStarted;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        nonce = readNonce(getIntent());
        if (nonce == null) {
            fail(R.string.altBillingInvalidLink);
            return;
        }
        if (savedInstanceState == null) {
            startFlow();
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        // A second tap while a flow is running is ignored; the running flow decides.
    }

    @Override
    protected void onDestroy() {
        if (billingClient != null) {
            billingClient.endConnection();
        }
        executor.shutdownNow();
        super.onDestroy();
    }

    static String readNonce(Intent intent) {
        if (intent == null) return null;
        Uri data = intent.getData();
        if (data == null
                || !"eksiegowyai".equals(data.getScheme())
                || !"alt-billing".equals(data.getHost())) {
            return null;
        }
        String value = data.getQueryParameter("nonce");
        return value != null && NONCE.matcher(value).matches() ? value : null;
    }

    private void startFlow() {
        if (flowStarted) return;
        flowStarted = true;
        billingClient = BillingClient.newBuilder(this)
                .enableAlternativeBillingOnly()
                .build();
        billingClient.startConnection(new BillingClientStateListener() {
            @Override
            public void onBillingSetupFinished(BillingResult result) {
                main.post(() -> {
                    if (result.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                        Log.w(TAG, "Billing setup failed: " + result.getResponseCode());
                        fail(R.string.altBillingUnavailable);
                        return;
                    }
                    checkAvailability();
                });
            }

            @Override
            public void onBillingServiceDisconnected() {
                // Each purchase uses a fresh connection; nothing to resume here.
            }
        });
    }

    private void checkAvailability() {
        billingClient.isAlternativeBillingOnlyAvailableAsync(result -> main.post(() -> {
            if (result.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                Log.w(TAG, "Alternative billing only not available: " + result.getResponseCode());
                fail(R.string.altBillingUnavailable);
                return;
            }
            showInformationDialog();
        }));
    }

    private void showInformationDialog() {
        billingClient.showAlternativeBillingOnlyInformationDialog(this, result -> main.post(() -> {
            int code = result.getResponseCode();
            if (code == BillingClient.BillingResponseCode.USER_CANCELED) {
                // Google shows the dialog again before the next purchase attempt.
                finish();
                return;
            }
            if (code != BillingClient.BillingResponseCode.OK) {
                Log.w(TAG, "Information dialog failed: " + code);
                fail(R.string.altBillingUnavailable);
                return;
            }
            createReportingDetails();
        }));
    }

    private void createReportingDetails() {
        billingClient.createAlternativeBillingOnlyReportingDetailsAsync((result, details) ->
                main.post(() -> {
                    if (result.getResponseCode() != BillingClient.BillingResponseCode.OK
                            || details == null) {
                        Log.w(TAG, "Reporting details failed: " + result.getResponseCode());
                        fail(R.string.altBillingUnavailable);
                        return;
                    }
                    requestCheckout(details.getExternalTransactionToken());
                }));
    }

    private void requestCheckout(String externalTransactionToken) {
        executor.execute(() -> {
            CheckoutResult checkout = postCheckout(nonce, externalTransactionToken);
            main.post(() -> {
                if (checkout.url == null) {
                    fail(checkout.errorMessage);
                    return;
                }
                openCheckout(checkout.url);
            });
        });
    }

    private static final class CheckoutResult {
        final Uri url;
        final int errorMessage;

        CheckoutResult(Uri url, int errorMessage) {
            this.url = url;
            this.errorMessage = errorMessage;
        }
    }

    private CheckoutResult postCheckout(String nonce, String token) {
        HttpURLConnection connection = null;
        try {
            URL url = new URL(BuildConfig.API_BASE_URL + "/api/billing/play-alt/checkout");
            connection = (HttpURLConnection) url.openConnection();
            connection.setRequestMethod("POST");
            connection.setConnectTimeout(TIMEOUT_MS);
            connection.setReadTimeout(TIMEOUT_MS);
            connection.setDoOutput(true);
            connection.setRequestProperty("Content-Type", "application/json");
            connection.setRequestProperty("Accept", "application/json");

            JSONObject body = new JSONObject();
            body.put("nonce", nonce);
            body.put("externalTransactionToken", token);
            byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
            try (OutputStream out = connection.getOutputStream()) {
                out.write(bytes);
            }

            int status = connection.getResponseCode();
            if (status == 410) {
                return new CheckoutResult(null, R.string.altBillingExpired);
            }
            if (status < 200 || status >= 300) {
                Log.w(TAG, "Checkout request failed: HTTP " + status);
                return new CheckoutResult(null, R.string.altBillingFailed);
            }
            // Backend envelope: { success: true, data: { checkoutUrl } }
            JSONObject response = new JSONObject(readAll(connection.getInputStream()));
            JSONObject data = response.optJSONObject("data");
            Uri checkoutUrl = Uri.parse(data != null ? data.optString("checkoutUrl", "") : "");
            if (!"https".equals(checkoutUrl.getScheme())
                    || !CHECKOUT_HOST.equals(checkoutUrl.getHost())) {
                Log.w(TAG, "Unexpected checkout URL host");
                return new CheckoutResult(null, R.string.altBillingFailed);
            }
            return new CheckoutResult(checkoutUrl, 0);
        } catch (Exception e) {
            Log.w(TAG, "Checkout request error: " + e.getClass().getSimpleName());
            return new CheckoutResult(null, R.string.altBillingFailed);
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private static String readAll(InputStream in) throws java.io.IOException {
        try (InputStream input = in; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[4096];
            int n;
            while ((n = input.read(buffer)) != -1) {
                out.write(buffer, 0, n);
            }
            return out.toString("UTF-8");
        }
    }

    private void openCheckout(Uri checkoutUrl) {
        try {
            new CustomTabsIntent.Builder().setShowTitle(true).build()
                    .launchUrl(this, checkoutUrl);
        } catch (Exception e) {
            // No Custom Tabs browser: fall back to any browser.
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, checkoutUrl));
            } catch (Exception ignored) {
                fail(R.string.altBillingFailed);
                return;
            }
        }
        finish();
    }

    private void fail(int message) {
        if (isFinishing()) return;
        Toast.makeText(this, message, Toast.LENGTH_LONG).show();
        finish();
    }
}
