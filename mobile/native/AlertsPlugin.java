package app.gatheringmarket;

import android.content.Context;
import android.content.SharedPreferences;

import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.concurrent.TimeUnit;

/**
 * Avisos con la app cerrada, en nativo (WorkManager): la tarea de JavaScript (@capacitor/background-runner) no corría
 * con la app cerrada. La app pasa aquí tus cartas con sync(); AlertsWorker mira el paquete cada ~15 min y avisa.
 */
@CapacitorPlugin(name = "Alerts")
public class AlertsPlugin extends Plugin {
    static final String WORK = "gm-alerts";

    static void schedule(Context ctx) {
        Constraints c = new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build();
        PeriodicWorkRequest w = new PeriodicWorkRequest.Builder(AlertsWorker.class, 15, TimeUnit.MINUTES).setConstraints(c).build();
        WorkManager.getInstance(ctx).enqueueUniquePeriodicWork(WORK, ExistingPeriodicWorkPolicy.KEEP, w);
    }

    @Override
    public void load() {
        WorkManager.getInstance(getContext()).cancelUniqueWork("app.gatheringmarket.prices");  // la tarea del plugin viejo (ya no está en el APK)
        schedule(getContext());
    }

    @PluginMethod
    public void sync(PluginCall call) {
        JSObject d = call.getData();
        SharedPreferences p = AlertsWorker.prefs(getContext());
        SharedPreferences.Editor e = p.edit().putString("cfg", d.toString());
        long ev = d.optLong("lastEvent", 0);
        if (ev > p.getLong("lastEvent", 0)) e.putLong("lastEvent", ev);  // lo que la app ya ha enseñado no se repite
        String day = d.optString("day", "");
        if (!day.isEmpty() && p.getString("lastDay", "").isEmpty()) e.putString("lastDay", day);
        e.apply();
        schedule(getContext());
        call.resolve();
    }

    @PluginMethod
    public void status(PluginCall call) {
        SharedPreferences p = AlertsWorker.prefs(getContext());
        JSObject r = new JSObject();
        try { r = new JSObject(p.getString("status", "{}")); } catch (Exception ignored) { }
        r.put("lastEvent", p.getLong("lastEvent", 0));
        call.resolve(r);
    }

    @PluginMethod
    public void test(PluginCall call) {
        AlertsWorker.notify(getContext(), call.getString("title", "Avisos activados"), call.getString("body", "Así te llegará cuando una carta tuya suba o baje."));
        call.resolve();
    }

    /** Para probar: hace la revisión ahora mismo (en segundo plano). */
    @PluginMethod
    public void runNow(PluginCall call) {
        WorkManager.getInstance(getContext()).enqueue(new androidx.work.OneTimeWorkRequest.Builder(AlertsWorker.class).build());
        call.resolve();
    }
}
