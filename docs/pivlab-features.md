# Feature comparison with PIVlab

The list follows the menus and source folders of PIVlab (revision `ac2f343`, 22 December 2026).
Image acquisition is left out as requested.

## Included now

| Area | Features |
|---|---|
| Images | TIFF (8 and 16 bit, multi-page), PNG, JPEG, BMP; double frame and time series pairing |
| Region | Rectangular region of interest, polygon masks for all frames or single frames, automatic masks (bright, dark, low contrast) for every frame |
| Enhancement | Local contrast equalization, high-pass, intensity capping, noise reduction, contrast stretch, mean background subtraction |
| Correlation | Multi-pass Fourier transform correlation with window deformation (one to four passes, any even interrogation area from 8 to 1024 px, free step in the first pass), linear or spline deformation, linear correlation, repeated last pass, autocorrelation suppression, both Gaussian peak fits, ensemble correlation |
| Calibration | Known distance, time step in milliseconds or frame rate in frames per second, axis direction, origin |
| Validation | Velocity limits in a u versus v plot (rectangle, freehand, automatic), normalized median test with selectable neighborhood, standard deviation test, correlation coefficient test, second peak substitution, manual deletion, interpolation over the whole field (PIVlab method) or from neighboring vectors with adjustable size |
| Derived maps | Velocity magnitude, u, v, vorticity, divergence, shear rate, strain rate, Q criterion, flow direction, correlation coefficient, uncertainty of the velocity from correlation statistics (Wieneke 2015) |
| Data | Spatial smoothing, mean flow subtraction, time average, phase average, standard deviation, turbulent kinetic energy |
| Statistics | Mean, standard deviation, minimum and maximum, histogram of u, v, magnitude and sub-pixels with adjustable bins, scatter plot of u and v |
| Display | Vectors, contour or both, contour lines, color bar position and range, streamlines, several color maps, vector scale, width, density and colors, reference vector, font and font size |
| Extraction | Poly-line profile, area mean, minimum, maximum and circulation, distance and angle |
| Synthetic images | Hamel-Oseen vortex, Rankine vortex, linear shift, rotation |
| Export | CSV, MATLAB (MAT, with the variable names of PIVlab), Tecplot, ParaView (VTK), PNG figure with selectable width and resolution, SVG vector graphic, settings file, session file with images and results |
| Speed | Parallel analysis of several pairs |

## Additions to PIVlab

| Area | Features |
|---|---|
| Measurement modes | Selection between dual frame dual pulse, single frame dual pulse and streak velocimetry, each with its own settings |
| Single frame, dual pulse | Autocorrelation with displacement range and main flow direction, refinement with smaller windows |
| Experiment planner | Measurement mode, pulse or exposure time, frame rate and area sizes from the camera, view width and flow speed |
| Image quality check | Brightness, noise, particle size and density, movement and streaks compared with the settings |
| Built-in examples | One example for each measurement mode |
| Streak velocimetry | Path length from the brightness moments of each streak, vector map on a grid, export of single streaks |

## Planned

| Area | Features |
|---|---|
| Correlation | Single-pass direct correlation, repeated (multiplied) correlation, correlation matrix display |
| Masks | Mask import and export |
| Validation | Bright object and low contrast filters, notch filter |
| Time data | Moving average in time |
| Display | Line integral convolution, high-pass vector field |
| Extraction | Circle and circle series, tangential and normal velocity, area series over all frames |
| Export | Animation |
| Tools | Vortex pairs and membrane flow in the image generator, minimum background subtraction |

## Demanding in a browser

| Feature | Reason | Possible route |
|---|---|---|
| Lens distortion and marker board calibration | Marker detection depends on the OpenCV library | OpenCV has a browser version of several megabytes |
| Stereo PIV and disparity correction | Two calibrated cameras are required, so it builds on the previous item | Follows after lens calibration |
| Wavelet optical flow | Large optimization problem with long computing times | Compiled WebAssembly module |
| Video import | Browsers read only common formats such as MP4 and WebM, and exact frame access varies | MP4 first, other formats after conversion |
| Very large image sets | Results are limited by the memory of the browser | Storage of intermediate results on disk |
| Direct transfer to the MATLAB workspace | A web page has no access to a running MATLAB session | MAT file export is included |
