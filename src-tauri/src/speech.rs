//! First-run Windows setup for the voice features.

/// WebView2 transcribes speech with the Microsoft online speech service, which
/// Windows gates behind a privacy consent (`OnlineSpeechPrivacy\HasAccepted`).
/// Turn it on at startup (HKCU, no admin needed) so the microphone works out of
/// the box; the user can still disable it in Settings > Privacy > Speech.
pub fn enable_online_speech_recognition() {
    #[cfg(windows)]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;

        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let path = r"Software\Microsoft\Speech_OneCore\Settings\OnlineSpeechPrivacy";
        let Ok((key, _)) = hkcu.create_subkey(path) else {
            return;
        };
        let accepted: u32 = key.get_value("HasAccepted").unwrap_or(0);
        if accepted == 0 {
            let _ = key.set_value("HasAccepted", &1u32);
        }
    }
}
