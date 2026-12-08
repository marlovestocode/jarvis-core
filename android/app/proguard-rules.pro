# Nothing reflective in the app; defaults are enough.
# Glance files each widget under its GlanceAppWidget class name. R8 merged those look-alike classes into one, so an
# update for one widget kind redrew every widget (they all turned into Weather). Keep each class, and its name, apart.
-keep class * extends androidx.glance.appwidget.GlanceAppWidget
