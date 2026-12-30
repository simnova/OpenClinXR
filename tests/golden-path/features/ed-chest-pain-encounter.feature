@golden-path
Feature: A new ED chest-pain case goes from authoring to faculty sign-off
  As the OpenClinXR team
  We want one case to travel through every role
  So that we can show the formative practice platform works end to end

  @GP-01
  Scenario: The author drafts a case and submits it for review
    Given Casey the case author is signed in to the admin site
    When Casey starts a new case called "ED chest pain - authoring"
    And Casey describes a patient with chest pressure that started on the stairs
    And Casey saves the case as a draft
    Then the case "ED chest pain - authoring" is listed as a draft
    When Casey submits the case for review
    Then the case "ED chest pain - authoring" is waiting for review
    And learners cannot open "ED chest pain - authoring" because it is not approved

  @GP-02
  Scenario: The approver approves a case through every review gate
    Given Avery the approver is signed in to the admin site
    And a case "ED chest pain - approval" is waiting for review
    When Avery records approval for clinical content, assessment, legal review and simulation quality
    Then the case "ED chest pain - approval" is listed as approved
    And the "Try this case in the room" link is available for "ED chest pain - approval"

  @GP-03
  Scenario: An exam is assembled from approved cases
    Given an approved case "ED chest pain - assembly" exists
    And Morgan the exam coordinator is signed in to the admin site
    When Morgan assembles a timed exam of 3 stations that includes "ED chest pain - assembly"
    Then the exam lists 3 stations with their time limits
    And one station uses the approved version of "ED chest pain - assembly"

  @GP-04
  Scenario: The learner talks with the patient at a station
    Given Lee the learner is at station 1 of an exam that includes "ED chest pain - conversation"
    And station 1 is in the encounter phase
    When Lee asks the patient "When did the chest pressure start?"
    Then the patient's turn is recorded as completed
    And the trace records that Lee asked about the history of the complaint
    When Lee asks the nurse "Could we get an ECG?"
    Then the trace records an ECG request

  @GP-05
  Scenario: The station clock moves the learner on
    Given Lee the learner is at station 1 of a 3-station exam
    When the encounter time ends
    Then station 1 moves to the note phase
    When Lee submits the patient note and the note time ends
    Then station 1 is closed
    And after the break Lee is at station 2 of 3
    And the trace of station 1 is kept unchanged

  @GP-06 @visual
  Scenario: The learner sees and uses the room in the browser
    Given Lee the learner opens the room for "ED chest pain - browser" in the browser
    Then the room has loaded the case "ED chest pain - browser"
    When Lee types "When did the chest pressure start?" and says it
    Then Lee's question appears as a caption in the room

  @GP-07
  Scenario: The faculty reviewer replays and signs off a finished exam
    Given a learner has finished an exam that includes "ED chest pain - review"
    And Fran the faculty reviewer is signed in to the admin site
    When Fran opens the review of that exam
    Then Fran sees each station with its recorded turns
    And Fran sees which rubric items the trace covers
    When Fran replays station 1
    Then the replay shows the learner's questions and the patient's replies in order
    And the replay does not allow changes to the recording
    When Fran finalizes the sign-off
    Then the sign-off is recorded as finalized with the server's time

  @GP-E2E
  Scenario: One case travels from a new draft to faculty sign-off
    Given Casey the case author, Avery the approver, Morgan the exam coordinator, Lee the learner and Fran the faculty reviewer can sign in
    When Casey drafts the case "ED chest pain - full journey" and submits it for review
    And Avery approves it through every review gate
    And Morgan assembles a timed exam of 3 stations that includes it
    And Lee opens the room from the approved case and talks with the patient at station 1
    And Lee completes each station as its time ends
    And Fran replays Lee's stations and finalizes the sign-off
    Then every step of the journey is recorded against the same case, exam and learner
