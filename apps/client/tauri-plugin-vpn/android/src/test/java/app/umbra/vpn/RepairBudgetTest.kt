package app.umbra.vpn

import org.junit.Assert.*
import org.junit.Test

class RepairBudgetTest {
    @Test fun noRestartForIsolatedMisses() {
        val budget = RepairBudget()
        repeat(5) {
            assertFalse(budget.failed(it * 300_000L))
            budget.healthy()
        }
    }

    @Test fun persistentOutageStopsAfterTwoAttempts() {
        val budget = RepairBudget()
        assertFalse(budget.failed(0))
        assertTrue(budget.failed(4000))
        assertFalse(budget.failed(8000))
        assertFalse(budget.failed(63000))
        assertTrue(budget.failed(64000))
        repeat(20) { assertFalse(budget.failed(128000 + it * 60_000L)) }
        assertEquals(60L, budget.nextCheckSeconds())
        budget.healthy()
        assertFalse(budget.failed(2_000_000))
        assertTrue(budget.failed(2_004_000))
    }

    @Test fun briefRecoveryDoesNotBypassCooldown() {
        val budget = RepairBudget()
        assertFalse(budget.failed(0))
        assertTrue(budget.failed(4000))
        budget.healthy()
        assertFalse(budget.failed(10000))
        assertFalse(budget.failed(14000))
        assertTrue(budget.failed(66000))
    }
}
