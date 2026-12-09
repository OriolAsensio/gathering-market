package app.gatherinone;

import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;

import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(OcrPlugin.class);  // lector de texto nativo del escáner
        registerPlugin(BatteryPlugin.class);  // avisos con la app cerrada: permiso de batería sin restricciones
        registerPlugin(AlertsPlugin.class);  // avisos con la app cerrada (WorkManager)
        super.onCreate(savedInstanceState);
        // Android 15 (pantalla de borde a borde): Capacitor deja sitio a las barras del sistema pero no al teclado, que tapaba
        // lo que escribías (cuenta, buscar…). Aquí el hueco de abajo es el mayor de los dos: con el teclado abierto, la web se encoge.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            View wv = getBridge().getWebView();
            ViewCompat.setOnApplyWindowInsetsListener(wv, (v, wi) -> {
                Insets bars = wi.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
                Insets ime = wi.getInsets(WindowInsetsCompat.Type.ime());
                ViewGroup.MarginLayoutParams mlp = (ViewGroup.MarginLayoutParams) v.getLayoutParams();
                mlp.leftMargin = bars.left;
                mlp.rightMargin = bars.right;
                mlp.topMargin = bars.top;
                mlp.bottomMargin = Math.max(bars.bottom, ime.bottom);
                v.setLayoutParams(mlp);
                return WindowInsetsCompat.CONSUMED;
            });
        }
    }
}
