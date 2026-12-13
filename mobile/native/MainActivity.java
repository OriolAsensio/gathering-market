package app.gatherinone;

import android.graphics.Rect;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;

import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private int barsBottom = 0;  // hueco de abajo por la barra de navegación (Android 15, de borde a borde)

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(OcrPlugin.class);  // lector de texto nativo del escáner
        registerPlugin(BatteryPlugin.class);  // avisos con la app cerrada: permiso de batería sin restricciones
        registerPlugin(AlertsPlugin.class);  // avisos con la app cerrada (WorkManager)
        // Versión de la app bajada de la web (ota/<versión>): si está rota (falta app.js o está vacío), se vuelve a la del APK.
        // Sin esto, una descarga mala dejaba la app en blanco y ni siquiera podía actualizarse.
        android.content.SharedPreferences wp = getSharedPreferences(com.getcapacitor.plugin.WebView.WEBVIEW_PREFS_NAME, MODE_PRIVATE);
        String ota = wp.getString(com.getcapacitor.plugin.WebView.CAP_SERVER_PATH, null);
        if (ota != null && !ota.isEmpty()) {
            java.io.File dir = new java.io.File(ota);
            for (String f : new String[]{"index.html", "config.js", "i18n.js", "engine.js", "app.js", "play.js", "life.js", "print.js", "guides.js", "supabase.js", "style.css"}) {
                if (new java.io.File(dir, f).length() == 0) { wp.edit().remove(com.getcapacitor.plugin.WebView.CAP_SERVER_PATH).apply(); break; }
            }
        }
        super.onCreate(savedInstanceState);
        View wv = getBridge().getWebView();
        // Android 15 (de borde a borde): sitio para las barras del sistema (lo que hacía Capacitor), sin el teclado
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            ViewCompat.setOnApplyWindowInsetsListener(wv, (v, wi) -> {
                Insets bars = wi.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
                ViewGroup.MarginLayoutParams mlp = (ViewGroup.MarginLayoutParams) v.getLayoutParams();
                mlp.leftMargin = bars.left;
                mlp.rightMargin = bars.right;
                mlp.topMargin = bars.top;
                barsBottom = bars.bottom;
                v.setLayoutParams(mlp);
                fitKeyboard(v);
                return WindowInsetsCompat.CONSUMED;
            });
        }
        // El teclado tapaba lo que escribías (buscar, cuenta…) porque en muchos móviles la ventana no se encoge.
        // En cualquier Android: lo que el teclado tapa de la web (parte visible de la ventana) se deja libre abajo.
        // Si la ventana ya se ha encogido sola, no tapa nada y no se añade nada.
        wv.getViewTreeObserver().addOnGlobalLayoutListener(() -> fitKeyboard(wv));
    }

    private void fitKeyboard(View wv) {
        View parent = (View) wv.getParent();
        if (parent == null) return;
        Rect visible = new Rect();
        wv.getWindowVisibleDisplayFrame(visible);
        int[] loc = new int[2];
        parent.getLocationOnScreen(loc);
        int covered = loc[1] + parent.getHeight() - visible.bottom;
        if (covered < parent.getRootView().getHeight() * 0.15) covered = 0;  // la barra de navegación no es el teclado
        int want = Math.max(barsBottom, covered);
        ViewGroup.MarginLayoutParams mlp = (ViewGroup.MarginLayoutParams) wv.getLayoutParams();
        if (mlp.bottomMargin != want) {
            mlp.bottomMargin = want;
            wv.setLayoutParams(mlp);
        }
    }
}
