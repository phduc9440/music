package com.ptit.music_be.utils;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.nio.charset.StandardCharsets;

import org.junit.jupiter.api.Test;

import com.ptit.music_be.dto.response.StudioTimelineResponse;
import com.ptit.music_be.exception.AppException;

class MusicXmlTimelineParserTest {

    private static StudioTimelineResponse parse(String score) {
        return MusicXmlTimelineParser.parse(
                "score-1", "hash", "Test score", 100, score.getBytes(StandardCharsets.UTF_8));
    }

    private static final String QUARTER =
            "<note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration></note>";

    private static StudioTimelineResponse parseMeasures(String measures) {
        return parse("<score-partwise version=\"3.1\"><part-list><score-part id=\"P1\"><part-name>P</part-name>"
                + "</score-part></part-list><part id=\"P1\">" + measures + "</part></score-partwise>");
    }

    @Test
    void shortPickupAndImplicitMeasuresKeepTheirWrittenLength() {
        StudioTimelineResponse timeline = parseMeasures("<measure number=\"0\" implicit=\"yes\">"
                + "<attributes><divisions>1</divisions><time><beats>3</beats><beat-type>4</beat-type></time></attributes>"
                + QUARTER + "</measure>"
                + "<measure number=\"1\">" + QUARTER.repeat(3) + "</measure>"
                + "<measure number=\"2\" implicit=\"yes\">" + QUARTER.repeat(2) + "</measure>");

        assertThat(timeline.measures())
                .extracting(StudioTimelineResponse.Measure::beats)
                .containsExactly(1.0, 3.0, 2.0);
        assertThat(timeline.notes().get(1).startBeat()).isEqualTo(1);
    }

    @Test
    void incompleteMeasureInTheMiddleStillFillsItsTimeSignature() {
        StudioTimelineResponse timeline = parseMeasures("<measure number=\"1\">"
                + "<attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>"
                + QUARTER.repeat(2) + "</measure>"
                + "<measure number=\"2\">" + QUARTER + "</measure>"
                + "<measure number=\"3\">" + QUARTER.repeat(2) + "</measure>");

        assertThat(timeline.measures())
                .extracting(StudioTimelineResponse.Measure::beats)
                .containsExactly(2.0, 2.0, 2.0);
    }

    @Test
    void readsTempoFromMeasureSoundAndFromTheMiddleOfAMeasure() {
        StudioTimelineResponse timeline = parseMeasures("<measure number=\"1\">"
                + "<attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>"
                + "<sound tempo=\"60\"/>" + QUARTER + "<direction><sound tempo=\"90\"/></direction>" + QUARTER
                + "</measure>"
                + "<measure number=\"2\"><sound tempo=\"120\"/>" + QUARTER.repeat(2) + "</measure>");

        assertThat(timeline.tempoBpm()).isEqualTo(60);
        assertThat(timeline.tempoChanges())
                .containsExactly(
                        new StudioTimelineResponse.TempoChange(1, 90, 1),
                        new StudioTimelineResponse.TempoChange(2, 120, 0));
    }

    @Test
    void buildsChordStepsAndQuarterNoteBeats() {
        StudioTimelineResponse timeline = parse("""
				<score-partwise version="3.1">
				<part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
				<part id="P1">
					<measure number="1">
					<attributes><divisions>2</divisions><time><beats>3</beats><beat-type>4</beat-type></time></attributes>
					<direction><sound tempo="120"/></direction>
					<note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><staff>1</staff></note>
					<note><chord/><pitch><step>E</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><staff>1</staff></note>
					<forward><duration>2</duration></forward>
					<note><pitch><step>G</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><staff>1</staff></note>
					</measure>
				</part>
				</score-partwise>
				""");

        assertThat(timeline.measureCount()).isEqualTo(1);
        assertThat(timeline.tempoBpm()).isEqualTo(120);
        assertThat(timeline.measures()).containsExactly(new StudioTimelineResponse.Measure(1, 0, 3, 1));
        assertThat(timeline.notes())
                .extracting(StudioTimelineResponse.Note::midi)
                .containsExactly(60, 64, 67);
        assertThat(timeline.notes().get(0).chordGroupId())
                .isEqualTo(timeline.notes().get(1).chordGroupId());
        assertThat(timeline.notes().get(0).startBeat()).isZero();
        assertThat(timeline.notes().get(2).startBeat()).isEqualTo(2);
        assertThat(timeline.steps()).hasSize(2);
        assertThat(timeline.steps().get(0).noteIds()).containsExactly("n0001", "n0002");
    }

    @Test
    void backupPositionsSecondStaffAtTheStartOfTheMeasure() {
        StudioTimelineResponse timeline = parse("""
				<score-partwise version="3.1">
				<part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
				<part id="P1">
					<measure number="1">
					<attributes><divisions>2</divisions><time><beats>3</beats><beat-type>4</beat-type></time></attributes>
					<note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><staff>1</staff></note>
					<note><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><staff>1</staff></note>
					<backup><duration>4</duration></backup>
					<note><pitch><step>G</step><octave>3</octave></pitch><duration>4</duration><voice>2</voice><staff>2</staff></note>
					</measure>
				</part>
				</score-partwise>
				""");

        assertThat(timeline.notes())
                .extracting(StudioTimelineResponse.Note::startBeat)
                .containsExactly(0.0, 0.0, 1.0);
        assertThat(timeline.notes().get(1).hand()).isEqualTo("LEFT");
        assertThat(timeline.steps()).hasSize(2);
        assertThat(timeline.steps().getFirst().noteIds()).containsExactly("n0001", "n0002");
    }

    @Test
    void tiedContinuationIsNotScorableAndGraceNotesAreNotScorable() {
        StudioTimelineResponse timeline = parse("""
				<score-partwise version="3.1">
				<part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
				<part id="P1">
					<measure number="1">
					<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
					<note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><tie type="start"/></note>
					<note><grace/><pitch><step>D</step><octave>4</octave></pitch></note>
					</measure>
					<measure number="2">
					<note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><tie type="stop"/></note>
					</measure>
				</part>
				</score-partwise>
				""");

        assertThat(timeline.notes()).hasSize(3);
        assertThat(timeline.notes().get(0).durationBeat()).isEqualTo(2);
        assertThat(timeline.notes().get(0).scorable()).isTrue();
        assertThat(timeline.notes().get(1).scorable()).isFalse();
        assertThat(timeline.notes().get(2).scorable()).isFalse();
        assertThat(timeline.steps()).hasSize(1);
        assertThat(timeline.measures())
                .extracting(StudioTimelineResponse.Measure::startBeat)
                // ô đầu chỉ có 1 trong 4 phách là ô lấy đà: ô sau bắt đầu ngay, như Player
                .containsExactly(0.0, 1.0);
    }

    @Test
    void laterTempoChangesAreKept() {
        StudioTimelineResponse timeline = parse("""
				<score-partwise version="3.1">
				<part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
				<part id="P1">
					<measure number="1">
					<attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>
					<note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration></note>
					</measure>
					<measure number="2">
					<direction><sound tempo="80"/></direction>
					<note><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration></note>
					</measure>
				</part>
				</score-partwise>
				""");

        assertThat(timeline.tempoBpm()).isEqualTo(100);
        assertThat(timeline.tempoChanges()).containsExactly(new StudioTimelineResponse.TempoChange(2, 80));
        assertThat(timeline.warnings()).isEmpty();
    }

    @Test
    void unfoldsRepeatsAndVoltasLikeThePlayer() {
        // ô 1 | ô 2 :|| volta 1 = ô 2, volta 2 = ô 3 → phát 1, 2, 1, 3
        StudioTimelineResponse timeline = parse("""
				<score-partwise version="3.1">
				<part-list><score-part id="P1"><part-name>Melody</part-name></score-part></part-list>
				<part id="P1">
					<measure number="1">
					<attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>
					<barline location="left"><repeat direction="forward"/></barline>
					<note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration></note>
					</measure>
					<measure number="2">
					<barline location="left"><ending number="1" type="start"/></barline>
					<note><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration></note>
					<barline location="right"><ending number="1" type="stop"/><repeat direction="backward"/></barline>
					</measure>
					<measure number="3">
					<barline location="left"><ending number="2" type="start"/></barline>
					<note><pitch><step>E</step><octave>4</octave></pitch><duration>2</duration></note>
					<barline location="right"><ending number="2" type="discontinue"/></barline>
					</measure>
				</part>
				</score-partwise>
				""");

        assertThat(timeline.measureCount()).isEqualTo(4);
        assertThat(timeline.measures())
                .extracting(StudioTimelineResponse.Measure::source)
                .containsExactly(1, 2, 1, 3);
        assertThat(timeline.notes())
                .extracting(StudioTimelineResponse.Note::midi)
                .containsExactly(60, 62, 60, 64);
        assertThat(timeline.notes())
                .extracting(StudioTimelineResponse.Note::measure)
                .containsExactly(1, 2, 3, 4);
        assertThat(timeline.notes())
                .extracting(StudioTimelineResponse.Note::startBeat)
                .containsExactly(0.0, 2.0, 4.0, 6.0);
        assertThat(timeline.notes().get(2).osmd().measureIndex()).isZero();
        assertThat(timeline.steps()).hasSize(4);
        assertThat(timeline.warnings()).containsExactly(MusicXmlTimelineParser.WARNING_REPEATS_UNFOLDED);
    }

    @Test
    void repeatTimesAttributePlaysTheSectionSeveralTimes() {
        StudioTimelineResponse timeline = parse("""
				<score-partwise version="3.1">
				<part-list><score-part id="P1"><part-name>Melody</part-name></score-part></part-list>
				<part id="P1">
					<measure number="1">
					<attributes><divisions>1</divisions><time><beats>1</beats><beat-type>4</beat-type></time></attributes>
					<note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration></note>
					<barline location="right"><repeat direction="backward" times="3"/></barline>
					</measure>
					<measure number="2">
					<note><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration></note>
					</measure>
				</part>
				</score-partwise>
				""");

        assertThat(timeline.measures())
                .extracting(StudioTimelineResponse.Measure::source)
                .containsExactly(1, 1, 1, 2);
    }

    @Test
    void handsOnlyForTwoStaffParts() {
        // part 1: giai điệu 1 khuông; part 2: piano 2 khuông
        StudioTimelineResponse timeline = parse("""
				<score-partwise version="3.1">
				<part-list>
					<score-part id="P1"><part-name>Voice</part-name></score-part>
					<score-part id="P2"><part-name>Piano</part-name></score-part>
				</part-list>
				<part id="P1">
					<measure number="1">
					<attributes><divisions>1</divisions><time><beats>1</beats><beat-type>4</beat-type></time></attributes>
					<note><pitch><step>A</step><octave>4</octave></pitch><duration>1</duration></note>
					</measure>
				</part>
				<part id="P2">
					<measure number="1">
					<attributes><divisions>1</divisions><staves>2</staves><time><beats>1</beats><beat-type>4</beat-type></time></attributes>
					<note><pitch><step>C</step><octave>5</octave></pitch><duration>1</duration><staff>1</staff></note>
					<backup><duration>1</duration></backup>
					<note><pitch><step>C</step><octave>3</octave></pitch><duration>1</duration><staff>2</staff></note>
					</measure>
				</part>
				</score-partwise>
				""");

        assertThat(timeline.notes())
                .extracting(StudioTimelineResponse.Note::midi, StudioTimelineResponse.Note::hand)
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple(69, null),
                        org.assertj.core.groups.Tuple.tuple(72, "RIGHT"),
                        org.assertj.core.groups.Tuple.tuple(48, "LEFT"));
    }

    private static final String HEAD = "<attributes><divisions>1</divisions><time><beats>1</beats><beat-type>4</beat-type>"
            + "</time></attributes>";

    private static String quarter(String step) {
        return "<note><pitch><step>" + step + "</step><octave>4</octave></pitch><duration>1</duration></note>";
    }

    private static String jump(String sound) {
        return "<direction><direction-type><words>x</words></direction-type><sound " + sound + "/></direction>";
    }

    @Test
    void expandsDaCapoAlFineLikeThePlayer() {
        StudioTimelineResponse timeline = parseMeasures("<measure number=\"1\">" + HEAD + quarter("C") + "</measure>"
                + "<measure number=\"2\">" + quarter("D") + jump("fine=\"yes\"") + "</measure>"
                + "<measure number=\"3\">" + quarter("E") + jump("dacapo=\"yes\"") + "</measure>");

        assertThat(timeline.measures())
                .extracting(StudioTimelineResponse.Measure::source)
                .containsExactly(1, 2, 3, 1, 2);
        assertThat(timeline.warnings()).doesNotContain(MusicXmlTimelineParser.WARNING_JUMPS_NOT_EXPANDED);
    }

    @Test
    void expandsDalSegnoAlCodaLikeThePlayer() {
        StudioTimelineResponse timeline = parseMeasures("<measure number=\"1\">" + HEAD + quarter("C") + "</measure>"
                + "<measure number=\"2\">" + jump("segno=\"s\"") + quarter("D") + "</measure>"
                + "<measure number=\"3\">" + quarter("E") + jump("tocoda=\"c\"") + "</measure>"
                + "<measure number=\"4\">" + quarter("F") + jump("dalsegno=\"s\"") + "</measure>"
                + "<measure number=\"5\">" + jump("coda=\"c\"") + quarter("G") + "</measure>");

        assertThat(timeline.measures())
                .extracting(StudioTimelineResponse.Measure::source)
                .containsExactly(1, 2, 3, 4, 2, 3, 5);
    }

    @Test
    void flagsDalSegnoWithoutASegno() {
        StudioTimelineResponse timeline = parseMeasures(
                "<measure number=\"1\">" + HEAD + quarter("C") + jump("dalsegno=\"s\"") + "</measure>");

        assertThat(timeline.warnings()).containsExactly(MusicXmlTimelineParser.WARNING_JUMPS_NOT_EXPANDED);
    }

    @Test
    void unisonVoicesAreScoredOnce() {
        // hai bè đồng âm (Encore/OMR hợp xướng): một phím không bấm hai lần cùng lúc được
        StudioTimelineResponse timeline = parseMeasures("<measure number=\"1\">"
                + "<attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>"
                + "<note><pitch><step>F</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice></note>"
                + "<backup><duration>2</duration></backup>"
                + "<note><pitch><step>F</step><octave>4</octave></pitch><duration>1</duration><voice>2</voice></note>"
                + "<note><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration><voice>2</voice></note>"
                + "</measure>");

        assertThat(timeline.notes()).hasSize(3);
        assertThat(timeline.notes())
                .filteredOn(StudioTimelineResponse.Note::scorable)
                .extracting(StudioTimelineResponse.Note::midi, StudioTimelineResponse.Note::durationBeat)
                .containsExactlyInAnyOrder(
                        org.assertj.core.groups.Tuple.tuple(65, 2.0), org.assertj.core.groups.Tuple.tuple(64, 1.0));
        assertThat(timeline.steps().getFirst().noteIds()).hasSize(1);
    }

    @Test
    void tieStopWithoutStartIsStillScoredBecauseThePlayerStrikesIt() {
        StudioTimelineResponse timeline = parseMeasures("<measure number=\"1\">" + HEAD
                + "<note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><tie type=\"stop\"/></note>"
                + "</measure>");

        assertThat(timeline.notes().getFirst().scorable()).isTrue();
    }

    @Test
    void graceNotesTakeTimeFromTheMainNoteLikeThePlayer() {
        StudioTimelineResponse timeline = parseMeasures("<measure number=\"1\">"
                + "<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>"
                + "<note><grace/><pitch><step>D</step><octave>4</octave></pitch></note>"
                + "<note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration></note>"
                + "<note><grace slash=\"yes\"/><pitch><step>F</step><octave>4</octave></pitch></note>"
                + "<note><pitch><step>E</step><octave>4</octave></pitch><duration>2</duration></note>"
                + "</measure>");

        // nốt hoa mỹ không gạch: nửa nốt chính; có gạch: 1/8 phách
        assertThat(timeline.notes())
                .extracting(StudioTimelineResponse.Note::midi, StudioTimelineResponse.Note::startBeat)
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple(62, 0.0),
                        org.assertj.core.groups.Tuple.tuple(60, 1.0),
                        org.assertj.core.groups.Tuple.tuple(65, 2.0),
                        org.assertj.core.groups.Tuple.tuple(64, 2.125));
    }

    @Test
    void afterGracesTakeTimeFromTheEndOfThePreviousNote() {
        // như ô 6 bài Hang Belem: nốt La rồi hai nốt hoa mỹ nhỏ trước vạch nhịp
        StudioTimelineResponse timeline = parseMeasures("<measure number=\"1\">"
                + "<attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>"
                + "<note><pitch><step>A</step><octave>4</octave></pitch><duration>2</duration></note>"
                + "<note><grace/><pitch><step>C</step><octave>5</octave></pitch></note>"
                + "<note><grace/><pitch><step>A</step><octave>4</octave></pitch></note>"
                + "</measure>"
                + "<measure number=\"2\">" + "<note><pitch><step>G</step><octave>4</octave></pitch><duration>2</duration></note></measure>");

        assertThat(timeline.notes())
                .extracting(StudioTimelineResponse.Note::midi, StudioTimelineResponse.Note::startBeat,
                        StudioTimelineResponse.Note::durationBeat)
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple(69, 0.0, 1.75),
                        org.assertj.core.groups.Tuple.tuple(72, 1.75, 0.125),
                        org.assertj.core.groups.Tuple.tuple(69, 1.875, 0.125),
                        org.assertj.core.groups.Tuple.tuple(67, 2.0, 2.0));
    }

    @Test
    void fermataHalvesTheTempoWhileTheNoteIsHeld() {
        StudioTimelineResponse timeline = parseMeasures("<measure number=\"1\">"
                + "<attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>"
                + "<sound tempo=\"60\"/>" + quarter("C")
                + "<note><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration><notations><fermata/></notations></note>"
                + "</measure><measure number=\"2\">" + quarter("E").repeat(2) + "</measure>");

        assertThat(timeline.tempoBpm()).isEqualTo(60);
        assertThat(timeline.tempoChanges())
                .containsExactly(
                        new StudioTimelineResponse.TempoChange(1, 30, 1),
                        new StudioTimelineResponse.TempoChange(2, 60, 0));
    }

    @Test
    void ritardandoSlowsDownGraduallyUntilATempo() {
        StudioTimelineResponse timeline = parseMeasures("<measure number=\"1\">"
                + "<attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>"
                + "<sound tempo=\"100\"/><direction><direction-type><words>rit.</words></direction-type></direction>"
                + quarter("C").repeat(2) + "</measure>"
                + "<measure number=\"2\"><direction><direction-type><words>a tempo</words></direction-type></direction>"
                + quarter("D").repeat(2) + "</measure>");

        assertThat(timeline.tempoChanges()).isNotEmpty();
        assertThat(timeline.tempoChanges())
                .filteredOn(change -> change.measure() == 1)
                .extracting(StudioTimelineResponse.TempoChange::bpm)
                .isSortedAccordingTo(java.util.Comparator.reverseOrder())
                .allMatch(bpm -> bpm < 100 && bpm >= 75);
        assertThat(timeline.tempoChanges().getLast()).isEqualTo(new StudioTimelineResponse.TempoChange(2, 100, 0));
    }

    @Test
    void caesuraAddsAPauseAfterTheNote() {
        StudioTimelineResponse timeline = parseMeasures("<measure number=\"1\">"
                + "<attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>"
                + "<note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration>"
                + "<notations><articulations><caesura/></articulations></notations></note>"
                + quarter("D") + "</measure>");

        assertThat(timeline.pauses()).containsExactly(new StudioTimelineResponse.Pause(1, 1, 1));
        assertThat(timeline.measures().getFirst().beats()).isEqualTo(2);
    }

    @Test
    void gradualOfMatchesThePlayerWording() {
        assertThat(MusicXmlTimelineParser.gradualOf("poco rit.")).isEqualTo("slower");
        assertThat(MusicXmlTimelineParser.gradualOf("molto rall.")).isEqualTo("slower");
        assertThat(MusicXmlTimelineParser.gradualOf("accel.")).isEqualTo("faster");
        assertThat(MusicXmlTimelineParser.gradualOf("a tempo")).isEqualTo("reset");
        assertThat(MusicXmlTimelineParser.gradualOf("Tempo I")).isEqualTo("reset");
        assertThat(MusicXmlTimelineParser.gradualOf("dolce")).isNull();
    }

    @Test
    void rejectsMalformedMusicXml() {
        assertThatThrownBy(() -> parse("<score-partwise><part>")).isInstanceOf(AppException.class);
    }
}
