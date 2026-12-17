-- lalal_app_submit.applescript
-- Works LALAL.AI's desktop app (com.omnisale.lalal.ai) for the Finder right-click action.
-- usage: osascript lalal_app_submit.applescript SOURCE.m4a dry LOGFILE "Stem name" ["Stem name" ...]
-- v1 (2026-12-07) is a dry run only. It hands the file to the app, looks for every stem tile,
-- opens Split Settings, then closes everything. It never presses Start Processing, so it spends nothing.
-- What the app exposes is written to LOGFILE.dump, so the real run can be written against real names.

property logFile : ""
property dumpFile : ""

on logLine(msg)
	set ts to do shell script "date '+%Y-%m-%d %H:%M:%S'"
	do shell script "printf '%s  %s\\n' " & quoted form of ts & " " & quoted form of msg & " >> " & quoted form of logFile
end logLine

on dumpLine(msg)
	do shell script "printf '%s\\n' " & quoted form of msg & " >> " & quoted form of dumpFile
end dumpLine

on txt(x)
	try
		return x as text
	on error
		return ""
	end try
end txt

on joinList(lst)
	set AppleScript's text item delimiters to ", "
	set s to lst as text
	set AppleScript's text item delimiters to ""
	return s
end joinList

on findAll(nm)
	set hits to {}
	tell application "System Events"
		tell process "Lalal.ai"
			set els to entire contents of window 1
			repeat with e in els
				set hit to false
				try
					if (name of e) is nm then set hit to true
				end try
				if not hit then
					try
						if (description of e) is nm then set hit to true
					end try
				end if
				if hit then set end of hits to (contents of e)
			end repeat
		end tell
	end tell
	return hits
end findAll

on waitFor(nm, secs)
	repeat with i from 1 to (secs * 2)
		set hits to my findAll(nm)
		if (count of hits) > 0 then return hits
		delay 0.5
	end repeat
	return {}
end waitFor

on lowest(hits)
	set best to missing value
	set bestY to -1
	tell application "System Events"
		repeat with h in hits
			try
				set {px, py} to position of h
				if py > bestY then
					set bestY to py
					set best to contents of h
				end if
			end try
		end repeat
	end tell
	return best
end lowest

on press(e)
	tell application "System Events"
		tell process "Lalal.ai"
			try
				perform action "AXPress" of e
				return "AXPress"
			end try
			try
				set {px, py} to position of e
				set {w, h} to size of e
				click at {px + (w / 2), py + (h / 2)}
				return "click-at"
			end try
		end tell
	end tell
	return "failed"
end press

on closeModal()
	set hits to my findAll("Close")
	tell application "System Events"
		repeat with h in hits
			set sr to ""
			try
				set sr to subrole of h
			end try
			if sr is not "AXCloseButton" then
				my press(contents of h)
				return true
			end if
		end repeat
	end tell
	return false
end closeModal

on dumpWindow(tag)
	tell application "System Events"
		tell process "Lalal.ai"
			set els to entire contents of window 1
			my dumpLine("=== " & tag & "   elements: " & (count of els))
			repeat with e in els
				set r to ""
				set nm to ""
				set ds to ""
				set vl to ""
				try
					set r to my txt(role of e)
				end try
				try
					set nm to my txt(name of e)
				end try
				try
					set ds to my txt(description of e)
				end try
				try
					set vl to my txt(value of e)
				end try
				my dumpLine(r & " | " & nm & " | " & ds & " | " & vl)
			end repeat
		end tell
	end tell
end dumpWindow

on run argv
	set srcPath to item 1 of argv
	set runMode to item 2 of argv
	set logFile to item 3 of argv
	set dumpFile to logFile & ".dump"
	set stemNames to items 4 thru -1 of argv
	set t0 to current date
	my logLine("START mode=" & runMode & " file=" & srcPath)
	if runMode is not "dry" then
		my logLine("STOP: only the dry run is built so far")
		return "only dry"
	end if
	try
		tell application "System Events" to set frontmost of process "Lalal.ai" to true
	on error errMsg
		my logLine("STOP: cannot reach Lalal.ai through System Events: " & errMsg)
		return "no app"
	end try
	delay 0.6
	set backEls to my findAll("Return to the previous page")
	if (count of backEls) > 0 then
		my press(item 1 of backEls)
		delay 0.6
	end if
	do shell script "open -b com.omnisale.lalal.ai " & quoted form of srcPath
	set conts to my waitFor("Continue", 8)
	if (count of conts) is 0 then
		my logLine("open -b did not raise the stem window, trying Add Files")
		set adds to my waitFor("Add Files", 3)
		if (count of adds) is 0 then
			my logLine("STOP: no Add Files button found")
			my dumpWindow("no Add Files")
			return "no add"
		end if
		my press(item 1 of adds)
		delay 1.5
		tell application "System Events"
			keystroke "g" using {command down, shift down}
			delay 0.8
			keystroke srcPath
			delay 0.6
			key code 36
			delay 1.2
			key code 36
		end tell
		set conts to my waitFor("Continue", 12)
	end if
	if (count of conts) is 0 then
		my logLine("STOP: the stem window never appeared")
		my dumpWindow("no stem window")
		return "no stem window"
	end if
	my logLine("stem window up after " & ((current date) - t0) & " s")
	my dumpWindow("stem window")
	set missingTiles to {}
	repeat with sn in stemNames
		set tile to my lowest(my findAll(contents of sn))
		if tile is missing value then set end of missingTiles to (contents of sn)
	end repeat
	my logLine("stem tiles found: " & ((count of stemNames) - (count of missingTiles)) & " of " & (count of stemNames) & "; missing: " & my joinList(missingTiles))
	set firstName to item 1 of stemNames
	set tile to my lowest(my findAll(firstName))
	if tile is not missing value then
		my logLine("tile " & firstName & ": " & (my press(tile)))
		delay 0.6
	end if
	set conts to my findAll("Continue")
	if (count of conts) > 0 then
		my logLine("Continue: " & (my press(item 1 of conts)))
	end if
	set starts to my waitFor("Start Processing", 8)
	if (count of starts) > 0 then
		my logLine("Split Settings is up. Start Processing is there and was NOT pressed.")
	else
		my logLine("Split Settings did not show a Start Processing button")
	end if
	my dumpWindow("split settings")
	repeat 3 times
		if (count of (my findAll("Start Processing"))) > 0 or (count of (my findAll("Continue"))) > 0 then
			my logLine("closing a window: " & (my closeModal()))
			delay 0.8
		end if
	end repeat
	my dumpWindow("after closing")
	my logLine("DONE dry run in " & ((current date) - t0) & " s")
	return "done"
end run
