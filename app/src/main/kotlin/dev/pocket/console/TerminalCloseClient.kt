package dev.pocket.console

import org.json.JSONArray
import org.json.JSONObject

/** A confirmation belongs to one connection and one immutable set of remote processes. */
internal class TerminalCloseClient(
    private val notify: (JSONObject) -> Unit,
    private val request: (String, JSONObject, CoreReply) -> Unit
) {
    private data class Target(
        val address: String, val created: Long, val pid: Long, val foregroundPid: Long, val parent: String,
        val follows: Boolean, val space: String, val tab: String, val name: String, val program: String
    ) {
        fun display() = json("address" to address, "createdMs" to created, "name" to name, "program" to program)
    }

    private data class Plan(
        val location: WorkspaceLayout.Location?, val roots: List<String>, val affected: Map<String, Target>
    )

    private class Review(val data: JSONObject) {
        val id = data.text("request")
        val scope = data.text("scope")
        val token = WorkspaceLayout.freshId("close")
        var plan: Plan? = null
        var confirmed = false
        val ended = mutableSetOf<String>()
    }

    @Volatile private var current: Review? = null
    private var layoutChanges = 0L

    fun layoutChanged() {
        layoutChanges++
    }

    @Synchronized fun prepare(data: JSONObject, supported: Boolean) {
        val review = Review(data)
        if (current?.confirmed == true) return report(review, "closeBusy")
        current = review
        if (!supported) return finish(review, "closeUnavailable")
        if (review.id.isEmpty() || review.scope !in setOf("pane", "tab")) return finish(review, "closeChanged")
        inspect(review)
    }

    @Synchronized fun cancel(id: String) {
        if (current?.id == id && current?.confirmed == false) current = null
    }

    @Synchronized fun confirm(data: JSONObject) {
        val review = current ?: return
        if (review.confirmed || review.id != data.text("request")) return
        if (review.plan == null || review.token != data.text("token") || review.scope != data.text("scope")) {
            return finish(review, "closeChanged")
        }
        review.confirmed = true
        inspect(review)
    }

    // Core has no atomic tab.close. Re-read both the desktop tree and the live
    // dependency graph immediately before each individual terminal.kill.
    private fun inspect(review: Review) {
        request("doc.get", json("name" to WorkspaceLayout.NAME)) { result, _ ->
            if (current !== review) return@request
            val layout = try {
                result?.let { WorkspaceLayout(it) }
            } catch (_: IllegalArgumentException) {
                null
            }
            if (layout == null) return@request finish(review, "closeUnavailable")
            val revision = layoutChanges
            request("terminal.list", JSONObject()) list@{ response, _ ->
                if (current !== review) return@list
                if (revision != layoutChanges) return@list finish(review, "closeChanged")
                val items = response?.optJSONArray("terminals") ?: return@list finish(review, "closeUnavailable")
                val plan = try {
                    plan(review, layout, items)
                } catch (e: UserError) {
                    return@list finish(review, e.key)
                } catch (_: IllegalArgumentException) {
                    return@list finish(review, "closeChanged")
                }
                checked(review, plan)
            }
        }
    }

    private fun target(item: JSONObject): Target {
        val address = item.text("address")
        val parent = item.text("parent")
        val prefix = address.substringBeforeLast('/', "").let { if (it.isEmpty()) "" else "$it/" }
        val labels = item.optJSONObject("labels")
        val summary = summary(item)
        require(address.isNotBlank() && item.optLong("created_ms") > 0 && item.optLong("pid") > 0)
        validate(parent.isEmpty() || item.opt("die_with_parent") is Boolean, "closeUnavailable")
        return Target(address, item.getLong("created_ms"), item.getLong("pid"),
            item.optJSONObject("foreground")?.optLong("pid") ?: 0,
            if (parent.isNotEmpty() && '/' !in parent) prefix + parent else parent,
            item.optBoolean("die_with_parent"), labels?.text("herdr.space").orEmpty(),
            labels?.text("herdr.tab").orEmpty(), summary.text("name"), summary.text("program"))
    }

    private fun liveTargets(items: JSONArray): Map<String, Target> {
        val live = mutableMapOf<String, Target>()
        for (i in 0 until items.length()) {
            val item = requireNotNull(items.optJSONObject(i))
            if (item.text("state") == "finished") continue
            require(item.text("state") == "live")
            val target = target(item)
            require(live.put(target.address, target) == null)
        }
        return live
    }

    private fun plan(review: Review, layout: WorkspaceLayout, items: JSONArray): Plan {
        val live = liveTargets(items)
        val original = review.data.text("address")
        val anchor = review.plan?.roots?.firstOrNull { it !in review.ended } ?: original
        val selected = requireNotNull(live[anchor])
        if (anchor == original) require(selected.created == review.data.optLong("createdMs"))
        val location = layout.location(anchor)
        require(location?.space.orEmpty() == review.data.text("space") &&
            location?.tab.orEmpty() == review.data.text("tabId"))
        val addresses = if (review.scope == "tab") {
            requireNotNull(location)
            validate(!location.mixed, "closeMixed")
            location.addresses - review.ended
        } else setOf(anchor)
        require(addresses.all { it in live })
        val space = location?.space ?: selected.space
        val tab = location?.tab ?: selected.tab
        val children = live.values.filter { it.follows }.groupBy { it.parent }
        val affected = mutableMapOf<String, Target>()
        val queue = ArrayDeque(addresses.sorted())
        while (queue.isNotEmpty()) {
            val address = queue.removeFirst()
            if (address in affected) continue
            val item = live.getValue(address)
            // The RPC also accepts mutable names. Only send canonical addresses.
            validate(address.matches(Regex("""(?:[A-Za-z0-9_.-]+/)*t[0-9a-z]+""")), "closeUnavailable")
            if (address !in addresses) {
                validate(layout.location(address) == null && (item.space.isEmpty() || item.space == space) &&
                    (item.tab.isEmpty() || item.tab == tab), "closeLinked")
            }
            affected[address] = item
            for (child in children[address].orEmpty()) queue.addLast(child.address)
        }
        // A child that outlives its parent is never inferred as a target.
        val roots = addresses.sorted().filter { address ->
            val item = affected.getValue(address)
            !item.follows || item.parent !in affected
        }.sortedBy { it == original }
        require(roots.isNotEmpty())
        return Plan(location?.copy(addresses = location.addresses - review.ended), roots, affected)
    }

    @Synchronized private fun checked(review: Review, plan: Plan) {
        if (current !== review) return
        val initial = review.plan
        if (initial == null) {
            review.plan = plan
            val location = plan.location
            val whole = location != null && !location.mixed && plan.affected.keys.containsAll(location.addresses)
            notify(json("type" to "closePreview", "request" to review.id, "token" to review.token,
                "scope" to review.scope, "targets" to JSONArray(plan.affected.values.map { it.display() }),
                "last" to (whole && location?.last == true), "mixed" to (location?.mixed == true),
                "whole" to whole, "dependent" to (plan.affected.size > plan.roots.size)))
            return
        }
        val location = initial.location
        if (!review.confirmed || plan.location != location?.copy(addresses = location.addresses - review.ended) ||
            plan.affected != initial.affected - review.ended || plan.roots.toSet() != initial.roots.toSet() - review.ended) {
            return finish(review, "closeChanged")
        }
        val address = initial.roots.first { it !in review.ended }
        request("terminal.kill", json("terminal" to address)) { result, error ->
            if (current !== review) return@request
            val target = initial.affected.getValue(address)
            if (error != null) return@request finish(review, "closeFailed")
            if (result?.text("address") != address || result.optLong("created_ms") != target.created ||
                result.text("state") != "finished" || result.text("reason") !in setOf("killed", "exited")) {
                return@request finish(review, "closeUnknown")
            }
            review.ended.add(address)
            verifyChildren(review, initial, address)
        }
    }

    private fun verifyChildren(review: Review, plan: Plan, address: String) {
        // The Core ends dependent descendants itself. Never send a second kill
        // for them, and verify their absence before moving to another pane.
        val children = plan.affected.values.filter { it.follows }.groupBy { it.parent }
        val queue = ArrayDeque(listOf(address))
        val dependents = mutableSetOf<String>()
        while (queue.isNotEmpty()) {
            for (child in children[queue.removeFirst()].orEmpty()) {
                if (dependents.add(child.address)) queue.addLast(child.address)
            }
        }
        fun advance() {
            if (review.ended.containsAll(plan.roots)) finish(review, "")
            else inspect(review)
        }
        if (dependents.isEmpty()) return advance()
        checkChildren(review, dependents, 4, ::advance)
    }

    // A kill reply can arrive just before the children finish. Only re-read
    // the list, never repeat the destructive request or expand its scope.
    private fun checkChildren(review: Review, dependents: Set<String>, retries: Int, advance: () -> Unit) {
        request("terminal.list", JSONObject()) { result, _ ->
            if (current !== review) return@request
            val items = result?.optJSONArray("terminals") ?: return@request finish(review, "closeUnknown")
            val remaining = try {
                liveTargets(items)
            } catch (_: IllegalArgumentException) {
                return@request finish(review, "closeUnknown")
            }
            if (dependents.any { it in remaining }) {
                if (retries == 0) return@request finish(review, "closeUnknown")
                return@request checkChildren(review, dependents, retries - 1, advance)
            }
            review.ended.addAll(dependents)
            advance()
        }
    }

    @Synchronized private fun finish(review: Review, reason: String) {
        if (current !== review) return
        current = null
        report(review, reason)
        notify(json("type" to "changed", "layout" to true))
    }

    private fun report(review: Review, reason: String) {
        notify(json("type" to "closeResult", "request" to review.id, "reason" to reason,
            "ended" to JSONArray(review.ended.toList())))
    }
}
