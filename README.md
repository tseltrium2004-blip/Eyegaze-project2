# Eye-Gaze Controlled Web Interface

This local university prototype provides nine-point webcam calibration, gaze selection of Home, Settings and Help, text-size and contrast preferences, and optional silent recordings. Keyboard and mouse navigation also work with the camera off.

You need desktop Chrome, Python 3, and a webcam for gaze input. Models and interface assets are bundled; there are no first-run model downloads, accounts or npm installation steps. Once Chrome and Python are installed, the application runs offline. Camera processing stays on your computer.

## Start the application

Extract the ZIP completely. Open Terminal (macOS) or PowerShell (Windows) **in the extracted `Assessment-1` folder containing this README and `app/`**. Do not enter `app/` first.

macOS:

```sh
python3 -m http.server 8000 --bind 127.0.0.1 --directory app
```

Windows:

```powershell
py -3 -m http.server 8000 --bind 127.0.0.1 --directory app
```

Keep that terminal open, then open **http://localhost:8000/** in desktop Chrome. Do not open `index.html` directly. If port 8000 is already in use, use 8001 in both the command and browser address. To finish, choose **Stop camera**, then press **Ctrl+C** in the terminal to stop the server.

## First use

1. Choose **Start camera**, allow Chrome's camera request, then choose **Calibrate**.
2. Look at each of the nine crosses. You or a helper clicks the cross or presses Enter/Space while it is focused. Keep looking until it moves; repeat for all nine points.
3. In **Check your gaze**, look between Left and Right. Park the mouse, look at rest briefly, then hold on **Open Home**. Choose Settings or Help the same way; look at rest early to cancel.
4. Alternatively, choose **Continue with keyboard or mouse** from the start. Use Tab and Enter/Space or click controls. Settings includes Restore defaults; the default hold is 1.5 seconds.

Webcam estimates can wander. Improved nine-point human accuracy and native Windows camera behaviour remain unverified; manual navigation is available throughout.

## Included files

`app/` contains the student-readable application source. `app/vendor/webgazer-3.5.3/` contains bundled WebGazer, models and original licences. `third-party/` supplies additional notices and corresponding upstream source. The editable report is `report/ICT308-Assessment-1-Technical-Report.docx`; the team must complete its marked submission fields.
