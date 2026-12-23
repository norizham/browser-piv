# Feature comparison with PIVlab

The list follows the menus and source folders of PIVlab (revision `ac2f343`, 22 December 2026).
Image acquisition is left out as requested.

## Included now

| Area | Features |
|---|---|
| Images | TIFF (8 and 16 bit, multi-page), PNG, JPEG, BMP; double frame and time series pairing |
| Region | Rectangular region of interest, polygon masks |
| Enhancement | Local contrast equalization, high-pass, intensity capping, noise reduction, contrast stretch, mean background subtraction |
| Correlation | Multi-pass Fourier transform correlation with window deformation (one to four passes), linear or spline deformation, linear correlation, repeated last pass, autocorrelation suppression, both Gaussian peak fits |
| Calibration | Known distance, time step, axis direction, origin |
| Validation | Velocity limits, normalized median test, standard deviation test, correlation coefficient test, second peak substitution, manual deletion, interpolation |
| Derived maps | Speed, u, v, vorticity, divergence, shear rate, strain rate, Q criterion, flow direction, correlation coefficient |
| Data | Spatial smoothing, time average, line profile, histogram, statistics |
| Export | CSV, PNG figure, settings file |
| Speed | Parallel analysis of several pairs |

## Planned

| Area | Features |
|---|---|
| Correlation | Ensemble correlation, single-pass direct correlation, repeated (multiplied) correlation, free window step, correlation matrix display, uncertainty map |
| Masks | Automatic masks (bright, dark, low contrast), mask import and export, different masks per frame |
| Validation | Bright object and low contrast filters, notch filter, freehand limits in a velocity scatter plot |
| Time data | Standard deviation, turbulent kinetic energy, phase average, moving average in time |
| Display | Streamlines, line integral convolution, mean flow subtraction, more color maps, reference vector |
| Extraction | Polyline and circle profiles, circulation, area mean and integral, distance and angle markers |
| Export | MATLAB (MAT), ParaView (VTK), Tecplot, animation, complete session files |
| Tools | Synthetic image generator with adjustable flow, minimum background subtraction |

## Demanding in a browser

| Feature | Reason | Possible route |
|---|---|---|
| Lens distortion and marker board calibration | Marker detection depends on the OpenCV library | OpenCV has a browser version of several megabytes |
| Stereo PIV and disparity correction | Two calibrated cameras are required, so it builds on the previous item | Follows after lens calibration |
| Wavelet optical flow | Large optimization problem with long computing times | Compiled WebAssembly module |
| Video import | Browsers read only common formats such as MP4 and WebM, and exact frame access varies | MP4 first, other formats after conversion |
| Very large image sets | Results are limited by the memory of the browser | Storage of intermediate results on disk |
| Direct transfer to the MATLAB workspace | A web page has no access to a running MATLAB session | MAT file export |
