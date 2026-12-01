package expo.modules.workservice

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * The foreground service of long work, for src/local/native/work.ts: `start` it with what the
 * notification shows, `update` that, `stop` it. `onTimeout` tells JS that Android 15+ stopped it at
 * its time limit.
 */
class WorkServiceModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("WorkService")
    Events("onTimeout")

    OnCreate {
      WorkService.timeoutListener = { sendEvent("onTimeout", mapOf<String, Any?>()) }
    }

    OnDestroy {
      WorkService.timeoutListener = null
    }

    // False when Android refused to start it (the app in the background) or there's no context.
    Function("start") { title: String, text: String?, percent: Int? ->
      val context = appContext.reactContext?.applicationContext
      if (context == null) false else WorkService.start(context, WorkContent(title, text, percent))
    }

    Function("update") { title: String, text: String?, percent: Int? ->
      WorkService.update(WorkContent(title, text, percent))
    }

    Function("stop") {
      WorkService.stop()
    }
  }
}
