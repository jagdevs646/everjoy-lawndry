package com.everjoy.lawndry;

import static org.junit.Assert.*;

import android.os.SystemClock;
import android.util.Log;
import android.view.ViewGroup;
import android.webkit.WebView;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class OfficeLayoutTest {
    private String evaluate(ActivityScenario<MainActivity> activity, String script) throws Exception {
        ArrayBlockingQueue<String> result = new ArrayBlockingQueue<>(1);
        activity.onActivity(a -> a.getBridge().getWebView().evaluateJavascript(script, result::offer));
        String value = result.poll(10, TimeUnit.SECONDS);
        assertNotNull("No response from WebView", value);
        return value;
    }

    private void waitFor(ActivityScenario<MainActivity> activity, String condition) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + 45000;
        while (!"true".equals(evaluate(activity, condition))) {
            assertTrue("Timed out waiting for " + condition, SystemClock.elapsedRealtime() < deadline);
            SystemClock.sleep(160);
        }
    }

    @Test
    public void officeShellAndOrderFiltersFitAndroidWebView() throws Exception {
        try (ActivityScenario<MainActivity> activity = ActivityScenario.launch(MainActivity.class)) {
            waitFor(activity, "!!document.querySelector('[autocomplete=username]')");
            waitFor(activity, "!!document.querySelector('.language-picker select')");
            assertTrue("Language picker should meet the minimum tap target",
                Double.parseDouble(evaluate(activity, "document.querySelector('.language-picker select').getBoundingClientRect().height")) >= 44);
            for (String[] language : new String[][] {
                {"hi", "साइन इन करें"},
                {"kn", "ಸೈನ್ ಇನ್ ಮಾಡಿ"},
                {"te", "సైన్ ఇన్ చేయండి"},
                {"mr", "साइन इन करा"},
                {"ta", "உள்நுழையுங்கள்"},
                {"en", "Sign in"}
            }) {
                evaluate(activity, "(() => {const picker=document.querySelector('.language-picker select');" +
                    "picker.value='" + language[0] + "';picker.dispatchEvent(new Event('change',{bubbles:true}));})()");
                waitFor(activity, "document.documentElement.lang==='" + language[0] +
                    "' && document.querySelector('h1')?.textContent==='" + language[1] + "'");
                assertEquals(language[0] + " sign-in should fit the WebView", "true",
                    evaluate(activity, "document.documentElement.scrollWidth<=innerWidth"));
                Log.i("EverjoyLayout", "Bundled sign-in language verified: " + language[0]);
            }
            for (int width : new int[] {320, 768, 1280, 390}) {
                double density = Double.parseDouble(evaluate(activity, "devicePixelRatio"));
                activity.onActivity(a -> {
                    WebView web = a.getBridge().getWebView();
                    ViewGroup.LayoutParams params = web.getLayoutParams();
                    params.width = (int)Math.round(width * density);
                    web.setLayoutParams(params);
                });
                waitFor(activity, "innerWidth === " + width + " && document.querySelector('.demo-tag').getBoundingClientRect().width > 0");
                JSONArray artwork = new JSONArray(evaluate(activity,
                    "[matchMedia('(prefers-reduced-motion: reduce)').matches," +
                    "getComputedStyle(document.querySelector('.demo-tag-hanger')).animationName," +
                    "getComputedStyle(document.querySelector('.public-art')).backgroundImage," +
                    "document.documentElement.scrollWidth," +
                    "Array.from(document.querySelectorAll('.login-setup a'), a=>a.getBoundingClientRect().height)]"));
                assertEquals("Tag should honor the system motion preference",
                    artwork.getBoolean(0) ? "none" : "tag-swing", artwork.getString(1));
                assertTrue("Sign-in uses the linen artwork", artwork.getString(2).contains("sign-in-linen"));
                assertTrue("Sign-in should fit the WebView", artwork.getInt(3) <= width);
                JSONArray actions = artwork.getJSONArray(4);
                assertEquals("Every account setup choice should be visible", 3, actions.length());
                for (int i = 0; i < actions.length(); i++) assertTrue("Account setup link is too short", actions.getDouble(i) >= 44);
                Log.i("EverjoyLayout", "Sign-in artwork and account links verified at " + width + " CSS px");
            }
            for (String[] flow : new String[][] {
                {"register", "Register", "5"},
                {"claim", "Have a claim code?", "2"},
                {"customer", "Create a customer account", "4"}
            }) {
                evaluate(activity, "document.querySelector('.login-setup a[href=\"#/" + flow[0] + "\"]').click()");
                waitFor(activity, "document.querySelector('h1')?.textContent==='" + flow[1] + "'");
                waitFor(activity, "document.querySelectorAll('.auth-card [required]:not(input[type=password])').length >= " + flow[2]);
                evaluate(activity, "document.querySelector('.auth-back').click()");
                waitFor(activity, "document.querySelector('h1')?.textContent==='Sign in'");
            }
            evaluate(activity, "document.querySelector('.login-recovery').click()");
            waitFor(activity, "document.querySelector('h1')?.textContent==='Forgot password'");
            evaluate(activity, "document.querySelector('.auth-back').click()");
            waitFor(activity, "document.querySelector('h1')?.textContent==='Sign in'");
            assertEquals("Student guide is available", "true", evaluate(activity, "!!document.querySelector('.login-links a[href=\"guide/students.html\"]')"));

            evaluate(activity, "(() => {" +
                "const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;" +
                "for(const [sel,value] of [['[autocomplete=username]','ADMIN'],['input[type=password]','Everjoy@123']]){" +
                "const e=document.querySelector(sel);set.call(e,value);e.dispatchEvent(new Event('input',{bubbles:true}));}" +
                "document.querySelector('form.auth-card').requestSubmit();})()");
            waitFor(activity, "!!document.querySelector('.ad-context')");
            for (int width : new int[] {320, 360, 390, 768, 1280}) {
                double density = Double.parseDouble(evaluate(activity, "devicePixelRatio"));
                activity.onActivity(a -> {
                    WebView web = a.getBridge().getWebView();
                    ViewGroup.LayoutParams params = web.getLayoutParams();
                    params.width = (int)Math.round(width * density);
                    web.setLayoutParams(params);
                });
                waitFor(activity, "innerWidth === " + width);
                evaluate(activity, "location.hash='/w/ALL/'");
                waitFor(activity, "!!document.querySelector('.office-today') && location.hash.startsWith('#/w/ALL/')");
                JSONArray home = new JSONArray(evaluate(activity, "[innerWidth,document.documentElement.scrollWidth," +
                    "document.querySelector('.ad-location select').getBoundingClientRect().height," +
                    "document.querySelector('.ad-tabs a').getBoundingClientRect().height]"));
                assertTrue("Office home overflows", home.getInt(1) <= width);
                if (width <= 768) {
                    assertTrue("Workspace picker is too short", home.getDouble(2) >= 44);
                    assertTrue("Mobile navigation is too short", home.getDouble(3) >= 44);
                }
                evaluate(activity, "location.hash='/w/CAMPUS/register?status=AGED_READY&from='");
                waitFor(activity, "document.querySelector('.order-queue')?.textContent.includes('Ready over 3 days') === true");
                JSONArray orders = new JSONArray(evaluate(activity, "[innerWidth,document.documentElement.scrollWidth," +
                    "document.querySelector('.order-search input').getBoundingClientRect().height]"));
                assertTrue("Order register overflows", orders.getInt(1) <= width);
                if (width <= 768) assertTrue("Order search is too short", orders.getDouble(2) >= 44);
                evaluate(activity, "location.hash='/w/ALL/stats'");
                waitFor(activity, "!!document.querySelector('.meter-row')");
                assertEquals("Analytics must fit the viewport", "true",
                    evaluate(activity, "document.documentElement.scrollWidth <= innerWidth"));
                Log.i("EverjoyLayout", "Office width=" + width + " home=" + home + " orders=" + orders);
            }

            double density = Double.parseDouble(evaluate(activity, "devicePixelRatio"));
            activity.onActivity(a -> {
                WebView web = a.getBridge().getWebView();
                ViewGroup.LayoutParams params = web.getLayoutParams();
                params.width = (int)Math.round(390 * density);
                web.setLayoutParams(params);
            });
            waitFor(activity, "innerWidth === 390");
            // Adding a row focuses its input and can open the keyboard, so measure it after resizing.
                evaluate(activity, "location.hash='/w/CAMPUS/settings?section=students'");
                waitFor(activity, "[...document.querySelectorAll('label.field')].some(e=>e.textContent.includes('Cooldown duration'))");
                evaluate(activity, "[...document.querySelectorAll('[role=tab]')].find(e=>e.textContent==='Prices & services').click()");
                waitFor(activity, "!!document.querySelector('[aria-label=\"Edit Dry cleaning\"]')");
                evaluate(activity, "document.querySelector('[aria-label=\"Edit Dry cleaning\"]').click()");
                waitFor(activity, "!!document.querySelector('.garment-prices-actions button')");
                evaluate(activity, "document.querySelector('.garment-prices-actions button').click()");
                waitFor(activity, "!!document.querySelector('.garment-price-list input')");
                JSONArray garment = new JSONArray(evaluate(activity,
                    "[document.querySelector('.garment-prices').scrollWidth,document.querySelector('.garment-prices').clientWidth," +
                    "document.querySelector('.garment-price-list input').getBoundingClientRect().height]"));
                assertTrue("Garment list overflows", garment.getInt(0) <= garment.getInt(1) + 1);
                assertTrue("Garment inputs are too short", garment.getDouble(2) >= 44);
                evaluate(activity, "document.querySelector('.service-form-sheet [aria-label=Close]').click()");
                Log.i("EverjoyLayout", "Garment editor width=390 bounds=" + garment);
            measurePeopleColumns(activity, "students", new String[] {"Name","ID card no.","Mobile phone","Joined date","Room no.","Hostel",
                "Account created date","Hostel plan","This month","In progress","Status","Actions"});
            measurePeopleColumns(activity, "staff", new String[] {"Name","Username","Mobile phone","Role","Workspaces",
                "Account created date","Taken this month","Handed over","Collected","Last active","Status","Actions"});
            measureStaffDetails(activity);
            measureLaundryOffices(activity);
        }
    }
    private void measurePeopleColumns(ActivityScenario<MainActivity> activity, String route, String[] expected) throws Exception {
        evaluate(activity, "location.hash='/w/CAMPUS/" + route + "'");
        String uniqueColumn = route.equals("staff") ? "workspaces" : "hostel";
        waitFor(activity, "location.hash === '#/w/CAMPUS/" + route + "' && " +
            "!!document.querySelector('th[data-column=" + uniqueColumn + "]') && " +
            "!!document.querySelector('th[data-column=account-created]') && " +
            "!!document.querySelector('td[data-label=\"Account created date\"]')");
        JSONArray headers = new JSONArray(evaluate(activity,
            "Array.from(document.querySelectorAll('table.ledger th[data-column]:not(.check-col)'), e=>e.textContent.trim())"));
        assertEquals(expected.length, headers.length());
        for (int i = 0; i < expected.length; i++) assertEquals(expected[i], headers.getString(i));
        assertEquals(route + " cards must fit the phone", "true",
            evaluate(activity, "document.documentElement.scrollWidth <= innerWidth"));
        Log.i("EverjoyLayout", route + " register column separation and status order verified at 390 CSS px");
    }

    private void measureStaffDetails(ActivityScenario<MainActivity> activity) throws Exception {
        waitFor(activity, "!!document.querySelector('.staff-directory tbody tr button')");
        assertEquals("Staff actions should be behind the Open button", "true", evaluate(activity,
            "Array.from(document.querySelectorAll('.staff-directory tbody tr')).every(row=>row.querySelectorAll('button').length===1)"));
        evaluate(activity, "Array.from(document.querySelectorAll('.staff-directory tbody tr')).find(row=>" +
            "row.querySelector('td.ord')?.textContent==='STAFF1').click()");
        waitFor(activity, "Array.from(document.querySelectorAll('.staff-detail-actions button')).some(e=>e.textContent==='Edit access')");
        assertEquals("Staff details must show all four actions", "true", evaluate(activity,
            "Array.from(document.querySelectorAll('.staff-detail-actions button'), e=>e.textContent).join(',')==='Work,Edit access,Reset password,Switch off'"));
        assertEquals("Staff details must fit the phone", "true", evaluate(activity,
            "document.querySelector('.staff-detail').scrollWidth <= document.querySelector('.staff-detail').clientWidth"));
        evaluate(activity, "document.querySelector('[role=dialog] [aria-label=Close]').click()");
        Log.i("EverjoyLayout", "Staff details actions verified in the Android WebView");
    }

    private void setInput(ActivityScenario<MainActivity> activity, String selector, String value) throws Exception {
        evaluate(activity, "(() => {const e=document.querySelector(" + JSONObject.quote(selector) +
            "); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value').set.call(e," +
            JSONObject.quote(value) + "); e.dispatchEvent(new Event('input',{bubbles:true}));})()");
    }

    private void createLaundryOffice(ActivityScenario<MainActivity> activity, String name, String location, String hostel) throws Exception {
        evaluate(activity, "document.querySelector('.laundry-directory button').click()");
        waitFor(activity, "!!document.querySelector('.laundry-hostel-options input')");
        setInput(activity, "[role=dialog] input[maxlength='80']", name);
        setInput(activity, "[role=dialog] textarea", location);
        evaluate(activity, "Array.from(document.querySelectorAll('.laundry-hostel-options label')).find(e=>e.textContent.trim()===" +
            JSONObject.quote(hostel) + ").querySelector('input').click()");
        evaluate(activity, "document.querySelector('[role=dialog] form').requestSubmit()");
        waitFor(activity, "Array.from(document.querySelectorAll('.laundry-office-list h3')).some(e=>e.textContent===" + JSONObject.quote(name) + ")");
    }

    private void chooseLaundryOffice(ActivityScenario<MainActivity> activity, String name) throws Exception {
        evaluate(activity, "(() => {const e=document.querySelector('.intake-office select');" +
            "e.value=Array.from(e.options).find(o=>o.textContent===" + JSONObject.quote(name) +
            ").value;e.dispatchEvent(new Event('change',{bubbles:true}));})()");
        waitFor(activity, "!!document.querySelector('#idcard')");
    }

    private void measureLaundryOffices(ActivityScenario<MainActivity> activity) throws Exception {
        evaluate(activity, "location.hash='/w/CAMPUS/settings?section=laundry'");
        waitFor(activity, "!!document.querySelector('.laundry-directory button')");
        createLaundryOffice(activity, "North Laundry", "Library gate", "Girls Hostel 1");
        createLaundryOffice(activity, "South Laundry", "Block B, ground floor", "Boys Hostel 2");
        assertEquals("Office directory must fit the phone", "true",
            evaluate(activity, "document.documentElement.scrollWidth<=innerWidth"));
        evaluate(activity, "document.querySelector('.ad-counter-btn').click()");
        waitFor(activity, "!!document.querySelector('.intake-office select, .workspace-chooser button')");
        evaluate(activity, "Array.from(document.querySelectorAll('.workspace-chooser button')).find(e=>e.textContent.startsWith('Campus'))?.click()");
        waitFor(activity, "!!document.querySelector('.intake-office select')");
        assertEquals("Office must be selected before searching", "true", evaluate(activity, "!document.querySelector('#idcard')"));

        chooseLaundryOffice(activity, "North Laundry");
        setInput(activity, "#idcard", "EJS:EJ2026006");
        evaluate(activity, "document.querySelector('.find-row').requestSubmit()");
        waitFor(activity, "document.querySelector('[role=alert]')?.textContent.includes('South Laundry (Block B, ground floor)') === true");
        assertEquals("Wrong office warning must fit Android WebView", "true", evaluate(activity, "document.documentElement.scrollWidth<=innerWidth"));
        assertEquals("Wrong office must not open the intake form", "true", evaluate(activity, "!document.querySelector('.order-form')"));
        chooseLaundryOffice(activity, "South Laundry");
        setInput(activity, "#idcard", "EJS:EJ2026006");
        evaluate(activity, "document.querySelector('.find-row').requestSubmit()");
        waitFor(activity, "!!document.querySelector('.order-form')");
        Log.i("EverjoyLayout", "Campus laundry offices and wrong-counter warning verified in Android WebView at 390 CSS px");
    }

}
