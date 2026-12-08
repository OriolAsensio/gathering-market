package app.gatheringmarket;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(OcrPlugin.class);  // lector de texto nativo del escáner
        registerPlugin(BatteryPlugin.class);
        registerPlugin(AlertsPlugin.class);  // avisos con la app cerrada (WorkManager)  // avisos con la app cerrada: permiso de batería sin restricciones
        super.onCreate(savedInstanceState);
    }
}
