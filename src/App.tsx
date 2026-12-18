import { useEffect, useRef, useState } from "react";
import { isAuthRetryableFetchError, type Session } from "@supabase/supabase-js";
import { clearSnapshot, readSnapshot, writeSnapshot } from "./cache";
import { supabase } from "./supabase";
import { Join } from "./components/Join";
import { Cookbook } from "./components/Cookbook";

export default function App() {
  // What this device remembers from last time (src/cache.ts): who you are and the recipes.
  const remembered = useRef(readSnapshot());
  // undefined = still looking it up, null = not signed in
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  // undefined = still looking it up, null = no name yet (show the code screen), string = member
  const [myName, setMyName] = useState<string | null | undefined>(remembered.current?.name);
  const justJoined = useRef(false);
  // Until the login is confirmed, go by what the device remembers: the cookbook is on screen at once.
  const uid = session === undefined ? remembered.current?.uid : session?.user.id;

  useEffect(() => {
    if (!supabase) return;
    let active = true;
    supabase.auth.getSession().then(({ data, error }) => {
      if (!active) return;
      // No connection while the login needs renewing: it is still there, so stay on what the device remembers.
      // The auth client renews it once the connection is back and reports that below.
      if (!data.session && error && isAuthRetryableFetchError(error) && remembered.current) return;
      setSession(data.session);
    });
    const { data } = supabase.auth.onAuthStateChange((event, s) => {
      // Without a session only an explicit sign-out counts; the first lookup is decided by getSession above.
      if (s || event === "SIGNED_OUT") setSession(s);
    });
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, []);

  // Look up the name once per signed-in user (and check that a remembered member still is one).
  useEffect(() => {
    if (!supabase || session === undefined) return;
    if (!uid) {
      remembered.current = null;
      clearSnapshot();
      setMyName(null);
      return;
    }
    if (remembered.current && remembered.current.uid !== uid) {
      // Someone else is signed in than the device remembers: forget the old member.
      remembered.current = null;
      clearSnapshot();
      setMyName(undefined);
    }
    let active = true;
    supabase
      .from("profiles")
      .select("display_name")
      .eq("id", uid)
      .maybeSingle()
      .then(({ data, error }) => {
        if (!active) return;
        if (error) {
          // On a network error, carry on with the name we have (or an empty one) rather than blocking the app.
          setMyName((prev) => (prev ? prev : ""));
          return;
        }
        const name = data?.display_name ?? null;
        if (name) {
          justJoined.current = false;
          writeSnapshot({ uid, name });
          remembered.current = readSnapshot();
          setMyName(name);
        } else if (!justJoined.current) {
          // No profile (any more): back to the code screen. Never overwrite a name the code screen just set
          // (this lookup may have started before the code was handed in).
          remembered.current = null;
          clearSnapshot();
          setMyName(null);
        }
      });
    return () => {
      active = false;
    };
  }, [uid, session]);

  if (!supabase) {
    return (
      <div className="gate">
        <div className="gate-card">
          <h1>Ons Kookboek</h1>
          <p>
            De app is nog niet gekoppeld aan Supabase. Vul <code>VITE_SUPABASE_URL</code> en{" "}
            <code>VITE_SUPABASE_ANON_KEY</code> in (in <code>.env</code> of in Vercel) en start de app opnieuw.
          </p>
        </div>
      </div>
    );
  }
  if (myName === undefined) {
    return (
      <div className="gate" aria-busy="true">
        <p className="hint">Laden…</p>
      </div>
    );
  }
  if (myName === null || !uid) {
    return (
      <Join
        onJoined={(name) => {
          justJoined.current = true;
          if (uid && name) {
            writeSnapshot({ uid, name });
            remembered.current = readSnapshot();
          }
          setMyName(name);
        }}
      />
    );
  }
  // `live` turns on the network once the login is confirmed; until then the cookbook shows what the device remembers.
  return <Cookbook key={uid} uid={uid} myName={myName} live={!!session} />;
}
