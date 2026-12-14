package app.gatherinone;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;

/**
 * Revisión en segundo plano (misma regla que tenía mobile/runners/background.js):
 *  1) avisos generales nuevos del paquete (baneos, torneos, cartas que se disparan…);
 *  2) una vez por día de precios: tus cartas que se alejan del último precio avisado (pct % y min céntimos);
 *  3) lista de deseos por debajo del precio objetivo.
 */
public class AlertsWorker extends Worker {
    static final String CHANNEL = "avisos";
    private int sent = 0;
    private JSONObject tx = new JSONObject();  // textos traducidos que manda la app (es → idioma de la app)
    private String tr(String s) { return tx.optString(s, s); }

    public AlertsWorker(@NonNull Context c, @NonNull WorkerParameters p) { super(c, p); }

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences("gm_alerts", Context.MODE_PRIVATE); }

    @NonNull
    @Override
    public Result doWork() {
        Context c = getApplicationContext();
        SharedPreferences p = prefs(c);
        try {
            run(c, p);
        } catch (Exception e) {
            status(p, new JSONObject(), "err", String.valueOf(e.getMessage()));
        }
        return Result.success();  // sin reintentos: la próxima vuelta llega en 15 min
    }

    private void run(Context c, SharedPreferences p) throws Exception {
        JSONObject cfg = new JSONObject(p.getString("cfg", "{}"));
        String pack = cfg.optString("pack", "");
        if (cfg.optJSONObject("t") != null) tx = cfg.optJSONObject("t");
        if (pack.isEmpty()) return;
        if (!pack.endsWith("/")) pack += "/";
        SharedPreferences.Editor ed = p.edit();
        JSONObject version = new JSONObject(get(pack + "version.json?t=" + System.currentTimeMillis()));
        String live = version.optString("live_version", "");
        // 1) Avisos generales
        if (!live.isEmpty() && !live.equals(p.getString("lastLive", ""))) {
            JSONArray events = new JSONArray(get(pack + "events.json?v=" + live));
            long last = p.getLong("lastEvent", 0), top = last;
            List<JSONObject> fresh = new ArrayList<>();
            for (int i = 0; i < events.length(); i++) {
                JSONObject e = events.getJSONObject(i);
                long id = e.optLong("id", 0);
                top = Math.max(top, id);
                String k = e.optString("kind", "");
                boolean muted = !cfg.optBoolean("bans", true) && (k.equals("ban") || k.equals("bans") || k.equals("unban"));  // campana de baneos apagada
                if (id > last && !k.equals("price") && !k.equals("wish") && !muted) fresh.add(e);
            }
            fresh.sort((a, b) -> Long.compare(a.optLong("id"), b.optLong("id")));
            if (last > 0) for (JSONObject e : fresh.subList(Math.max(0, fresh.size() - 6), fresh.size()))
            {
                // en el idioma de la app si el paquete trae la traducción (pipeline/translate_events.mjs)
                JSONObject t = e.optJSONObject("t");
                JSONArray tl = t == null ? null : t.optJSONArray(cfg.optString("lang", "es"));
                say(c, clean(tl != null ? tl.optString(0) : e.optString("title")), tl != null ? tl.optString(1) : e.optString("body", ""));
            }
            ed.putLong("lastEvent", top).putString("lastLive", live).apply();
        }
        // Cambio de fuente de precios: se empieza de cero sin avisar
        String since = version.optString("price_since", "");
        if (!since.isEmpty() && !since.equals(p.getString("priceSince", ""))) ed.putString("priceSince", since).putString("base", "{}").apply();
        // 2) y 3) Tus cartas, una vez por día de precios
        String day = version.optString("day", "");
        JSONArray own = cfg.optJSONArray("own");
        int cards = own == null ? 0 : own.length();
        if (day.isEmpty() || day.equals(p.getString("lastDay", ""))) { status(p, new JSONObject().put("day", day).put("cards", cards).put("same", true), null, null); return; }
        boolean sameCards = version.optString("cards_version").equals(cfg.optString("cardsVersion"));
        JSONArray wishes = cfg.optJSONArray("wishes");
        JSONObject names = cfg.optJSONObject("names");
        if (names == null) names = new JSONObject();
        JSONObject alert = cfg.optJSONObject("alert");
        int pct = alert == null ? 10 : alert.optInt("pct", 10), min = alert == null ? 50 : alert.optInt("min", 50);
        JSONObject prices = null;
        if (sameCards && ((own != null && own.length() > 0) || (wishes != null && wishes.length() > 0)))
            prices = new JSONObject(get(pack + "prices.json?d=" + day));
        List<long[]> hits = new ArrayList<>();
        List<String> hitNames = new ArrayList<>();
        if (prices != null && own != null) {
            JSONArray eur = prices.getJSONArray("eur"), foil = prices.optJSONArray("eur_foil");
            JSONObject base = new JSONObject(p.getString("base", "{}"));
            for (int i = 0; i < own.length(); i++) {
                JSONArray o = own.getJSONArray(i);
                String k = o.getString(0);
                int pi = o.getInt(1);
                JSONArray arr = o.optInt(2) == 1 ? foil : eur;
                if (arr == null || pi >= arr.length() || arr.isNull(pi)) continue;
                long now = arr.getLong(pi);
                if (!base.has(k)) { base.put(k, now); continue; }
                long old = base.getLong(k);
                long diff = Math.abs(now - old);
                if (old >= 10 && diff >= min && diff * 100 / old >= pct && !(now > old * 10 && old < 100)) {
                    hits.add(new long[]{old, now});
                    hitNames.add(names.optString(k, tr("Una carta tuya")));
                    base.put(k, now);
                }
            }
            ed.putString("base", base.toString()).apply();
        } else if (!sameCards && own != null && own.length() > 0) {
            // Han salido cartas nuevas (pasa casi cada día) y las posiciones de prices.json ya no valen hasta abrir la app:
            // entonces, los cambios de un día para otro de changes.json, que van por id de carta.
            // shortcut: aquí no se cuenta la subida poco a poco ni la lista de deseos; vuelve a contar al abrir la app
            JSONObject ch = new JSONObject(get(pack + "changes.json?d=" + day)).optJSONObject("c");
            JSONObject base = new JSONObject(p.getString("base", "{}"));
            for (int i = 0; ch != null && i < own.length(); i++) {
                String k = own.getJSONArray(i).getString(0);
                JSONArray v = ch.optJSONArray(k);
                if (v == null) continue;
                long old = v.getLong(0), now = v.getLong(1), diff = Math.abs(now - old);
                if (old > 0 && diff >= min && diff * 100 / old >= pct) {
                    hits.add(new long[]{old, now});
                    hitNames.add(names.optString(k, tr("Una carta tuya")));
                    base.put(k, now);
                }
            }
            ed.putString("base", base.toString()).apply();
        }
        if (!hits.isEmpty()) {
            if (hits.size() <= 3) {
                for (int i = 0; i < hits.size(); i++) {
                    long[] h = hits.get(i);
                    int pc = Math.round((h[1] - h[0]) * 100f / h[0]);
                    say(c, tr(pc > 0 ? "Sube" : "Baja") + " " + hitNames.get(i), line(hitNames.get(i), h));
                }
            } else {
                int up = 0;
                StringBuilder body = new StringBuilder();
                for (int i = 0; i < hits.size(); i++) {
                    if (hits.get(i)[1] > hits.get(i)[0]) up++;
                    if (i < 5) body.append(i > 0 ? "\n" : "").append(line(hitNames.get(i), hits.get(i)));
                }
                int down = hits.size() - up;
                String t = (up > 0 ? up + " " + tr("suben") : "") + (up > 0 && down > 0 ? " · " : "") + (down > 0 ? down + " " + tr("bajan") : "") + " " + tr("en tu colección");
                say(c, t, body.toString());
            }
        }
        if (prices != null && wishes != null) {
            JSONArray eur = prices.getJSONArray("eur");
            JSONObject hit = new JSONObject(p.getString("wishHit", "{}"));
            for (int i = 0; i < wishes.length(); i++) {
                JSONObject w = wishes.getJSONObject(i);
                JSONArray pis = w.optJSONArray("pis");
                long best = Long.MAX_VALUE;
                for (int j = 0; pis != null && j < pis.length(); j++) {
                    int pi = pis.getInt(j);
                    if (pi < eur.length() && !eur.isNull(pi)) best = Math.min(best, eur.getLong(pi));
                }
                if (best == Long.MAX_VALUE) continue;
                String n = w.optString("name");
                long target = w.optLong("target");
                if (best <= target && !hit.has(n)) { say(c, n + " a " + euro(best), tr("Ha bajado de tu precio objetivo") + " (" + euro(target) + ")."); hit.put(n, day); }
                else if (best > target) hit.remove(n);
            }
            ed.putString("wishHit", hit.toString()).apply();
        }
        ed.putString("lastDay", day).apply();
        status(p, new JSONObject().put("day", day).put("cards", cards), null, null);
    }

    private void status(SharedPreferences p, JSONObject s, String k, String v) {
        try {
            s.put("at", System.currentTimeMillis()).put("sent", sent);
            if (k != null) s.put(k, v == null ? "" : v.substring(0, Math.min(200, v.length())));
            p.edit().putString("status", s.toString()).apply();
        } catch (Exception ignored) { }
    }

    private static String line(String name, long[] h) {
        int pc = Math.round((h[1] - h[0]) * 100f / h[0]);
        return name + " " + (pc > 0 ? "+" : "") + pc + "% (" + euro(h[0]) + " → " + euro(h[1]) + ")";
    }

    private static String euro(long cents) { return String.format(Locale.ROOT, "%.2f", cents / 100.0).replace(".", ",") + " €"; }

    /** Sin emoji al principio del título (la app no usa emojis). */
    private static String clean(String t) { return t.replaceFirst("^[^\\p{L}\\p{N}]+", ""); }

    private static String get(String u) throws Exception {
        HttpURLConnection h = (HttpURLConnection) new URL(u).openConnection();
        h.setConnectTimeout(20000);
        h.setReadTimeout(60000);
        try (InputStream in = h.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] b = new byte[65536];
            for (int n; (n = in.read(b)) > 0; ) out.write(b, 0, n);
            return out.toString("UTF-8");
        } finally { h.disconnect(); }
    }

    private static int nextId = (int) (System.currentTimeMillis() % 1000000);

    static void notify(Context c, String title, String body) {
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm.getNotificationChannel(CHANNEL) == null)
            nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Avisos de precios y torneos", NotificationManager.IMPORTANCE_DEFAULT));
        Intent open = c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());
        PendingIntent pi = open == null ? null : PendingIntent.getActivity(c, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        int icon = c.getResources().getIdentifier("ic_stat_gm", "drawable", c.getPackageName());
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, CHANNEL)
            .setSmallIcon(icon != 0 ? icon : c.getApplicationInfo().icon)
            .setColor(0xFFD6A84E)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setAutoCancel(true);
        if (pi != null) b.setContentIntent(pi);
        try { NotificationManagerCompat.from(c).notify(nextId++, b.build()); } catch (SecurityException ignored) { /* sin permiso de notificaciones */ }
    }

    private void say(Context c, String t, String b) { sent++; notify(c, t, b); }
}
